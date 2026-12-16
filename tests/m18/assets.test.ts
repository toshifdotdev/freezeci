import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  linkSync,
  symlinkSync,
  readFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { buildFor } from '../../scripts/m18/spec.ts';
import { snapshot } from '../../scripts/m18/assets.ts';
import { checkCss, inspectModule } from '../../scripts/m18/edges.ts';
import { allowed } from '../../scripts/graph.ts';

const build = buildFor('1'.repeat(40));
const code = 'self.boot = true;';
const html = '<!doctype html><html><head><script>' + code + '</script></head><body></body></html>';
function isolated(check: (root: string, js: string) => void) {
  const root = mkdtempSync(join(tmpdir(), 'compat-'));
  try {
    const js = join(root, '_next/static/chunk.js');
    mkdirSync(join(root, '_next/static'), { recursive: true });
    writeFileSync(join(root, 'index.html'), html);
    writeFileSync(js, code);
    check(root, js);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
}
it('binds build, policy and every served byte, including late chunks', () => {
  isolated((root, js) => {
    const { digest } = snapshot(root, build);
    const app = snapshot(root, build, digest);
    const expected = createHash('sha256').update(code).digest('base64');
    expect(app.manifest.csp).toContain("'sha256-" + expected + "'");
    expect(app.manifest.csp).not.toMatch(/unsafe-|blob:|data:|\*/);
    for (const directive of [
      'frame-ancestors',
      'base-uri',
      'connect-src',
      'form-action',
      'style-src-attr',
      'script-src-attr',
    ])
      expect(app.manifest.csp).toContain(directive + " 'none'");
    expect(app.read('/../index.html')).toBeNull();
    expect(app.read('/_next/static/chunk.js?x')).toBeNull();
    expect(() => snapshot(root, buildFor('2'.repeat(40)), digest)).toThrow('integrity mismatch');
    writeFileSync(js, 'changed');
    expect(() => snapshot(root, build, digest)).toThrow('integrity mismatch');
    expect(app.read('/_next/static/chunk.js')!.body.toString()).toBe(code);
    writeFileSync(js, code);
    writeFileSync(join(root, 'index.html'), html.replace(code, 'changed'));
    expect(() => snapshot(root, build, digest)).toThrow('integrity mismatch');
    rmSync(js);
    expect(() => snapshot(root, build, digest)).toThrow('integrity mismatch');
  });
});

it('refuses injection, unsupported files, links and dev-only payloads', () => {
  isolated((root, js) => {
    const index = join(root, 'index.html');
    for (const unsafe of [
      '<img src="https://invalid.example/x">',
      '<script src="//invalid.example/x.js"></script>',
      '<svg onload="run()"></svg>',
      '<div style="color:red"></div>',
      '<base href="/">',
      '<img src="#main">',
      '<link href="#main">',
      '<a href="#other">Unexpected anchor</a>',
      '<script src="#main"></script>',
      '<iframe></iframe>',
      '<form></form>',
      'FREEZECI_PRIVATE_CANARY',
    ]) {
      writeFileSync(index, unsafe);
      expect(() => snapshot(root, build)).toThrow('Unsafe static export');
    }
    writeFileSync(index, html);
    for (const item of ['extra.map', 'private.env', 'viewer.svg']) {
      const path = join(root, '_next/static', item);
      writeFileSync(path, '');
      expect(() => snapshot(root, build)).toThrow('Unsafe static export');
      rmSync(path);
    }
    for (const attach of [symlinkSync, linkSync]) {
      attach(js, js + '.js');
      expect(() => snapshot(root, build)).toThrow('Unsafe static export');
      rmSync(js + '.js');
    }
  });
});

it('rejects feature, server, type-only, CSS and dynamic dependency escapes', () => {
  const app = 'frontend/apps/local-ui/';
  const path = 'src/compatibility.tsx';
  const source = readFileSync(app + path, 'utf8');
  expect(inspectModule(path, source)).toContain('./detail');
  expect(allowed('ui', '@heroui/react/button')).toBe(true);
  for (const name of [
    '@freezeci/ui',
    '@freezeci/contracts/descriptor',
    '@freezeci/contracts/limit',
    '@freezeci/contracts/protocol',
  ]) {
    expect(allowed('local-ui', name)).toBe(true);
    for (const owner of ['local', 'local-api', 'contracts', 'ui'])
      expect(allowed(owner, name)).toBe(false);
  }
  const entry = 'packages/ui/index.ts';
  const controls = readFileSync('frontend/' + entry, 'utf8');
  expect(inspectModule(entry, controls)).toEqual(['@heroui/react/button', './src/primitives']);
  const shared = 'packages/ui/src/primitives.tsx';
  const primitives = readFileSync('frontend/' + shared, 'utf8');
  expect(inspectModule(shared, primitives)).toEqual(['react', 'lucide-react', 'motion']);
  for (const name of [
    '@testing-library/dom',
    '@testing-library/react',
    '@testing-library/user-event',
    'msw',
  ]) {
    for (const owner of ['local-ui', 'ui']) expect(allowed(owner, name)).toBe(false);
  }
  for (const name of ['zustand', '@tanstack/react-query', 'react-hook-form']) {
    expect(allowed('local-ui', name)).toBe(true);
    expect(allowed('ui', name)).toBe(false);
    expect(() => inspectModule(shared, primitives + "\nimport '" + name + "';")).toThrow();
  }
  for (const extra of [
    "import '@freezeci/contracts/descriptor';",
    "import '../../apps/local-ui/src/dashboard';",
    "import './gallery';",
    "fetch('/')",
  ]) {
    expect(() => inspectModule(shared, primitives + '\n' + extra)).toThrow();
  }
  expect(() => inspectModule(entry, controls.replace('Button', 'Button, Link'))).toThrow(
    'Unexpected control export',
  );
  const client = readFileSync(app + 'src/client.ts', 'utf8');
  expect(inspectModule('src/client.ts', client)).toContain('@freezeci/contracts/protocol');
  expect(() => inspectModule('src/client.ts', client.replace('import type', 'import'))).toThrow(
    'Expected type-only browser contract',
  );
  expect(() =>
    inspectModule(
      'src/client.ts',
      client.replace('@freezeci/contracts/descriptor', '../dist/descriptor.js'),
    ),
  ).toThrow('Unexpected UI dependency');
  expect(() => inspectModule(path, '/// <reference types="node" />\n' + source)).toThrow(
    'Unexpected UI directive',
  );
  for (const name of [
    '@freezeci/contracts',
    '@freezeci/contracts/local-web/v1',
    '@freezeci/contracts/local-web/v1/protected',
    '@freezeci/contracts/local-web/v1/codec',
    '@freezeci/contracts/v1',
    '@freezeci/contracts/dist/descriptor.js',
    '@freezeci/ui/index.ts',
    '@heroui/react',
    '@heroui/react/button',
    'node:fs',
    '@freezeci/private',
    '@freezeci/sdk',
    'msw',
    'react-aria',
    'react-aria-components',
    'react-aria-components/Button',
    '@internationalized/date',
    '@react-spectrum/provider',
    '@adobe/react-spectrum',
    '@freezeci/contracts/node',
    '../app/page',
  ]) {
    expect(allowed('local-ui', name)).toBe(false);
    expect(() => inspectModule(path, source + "\nimport '" + name + "';")).toThrow(
      'Unexpected UI dependency',
    );
    expect(() => inspectModule(path, source + "\nimport type { X } from '" + name + "';")).toThrow(
      'Unexpected UI dependency',
    );
  }
  expect(() => inspectModule(path, source + "\nimport './detail';")).toThrow('Eager detail');
  expect(() => inspectModule(path, source + '\nimport(computed);')).toThrow('Unreviewed lazy');
  expect(() => inspectModule(path, source + '\nnew WebSocket(location.href);')).toThrow(
    'Unexpected browser capability',
  );
  const css = readFileSync(app + 'app/shell.css', 'utf8');
  checkCss(css);
  expect(() => checkCss(css + 'div{background:url(x)}')).toThrow('Unexpected stylesheet');
});
