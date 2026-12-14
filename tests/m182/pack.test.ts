import { expect, it } from 'vitest';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildFor } from '../../scripts/m18/spec.ts';
import { snapshot } from '../../scripts/m18/assets.ts';

it('Q1 binds all required pairing assets and never serves a compatibility-only chunk', () => {
  const root = mkdtempSync(join(tmpdir(), 'pair-assets-'));
  try {
    const html = join(root, 'pair', 'index.html');
    const dir = join(root, '_next', 'static');
    mkdirSync(dir, { recursive: true });
    mkdirSync(join(root, 'pair'));
    writeFileSync(
      html,
      '<link rel="stylesheet" href="/_next/static/p.css"><script src="/_next/static/p.js"></script>',
    );
    writeFileSync(join(dir, 'p.css'), 'body{}');
    writeFileSync(join(dir, 'p.js'), 'void 0');
    writeFileSync(join(dir, 'extra.js'), 'Local interface check');
    const load = () => snapshot(root, buildFor('7'.repeat(40)), undefined, true);
    const paired = load();
    expect(Object.keys(paired.manifest.entries).sort()).toEqual([
      '/',
      '/_next/static/p.css',
      '/_next/static/p.js',
    ]);
    expect(paired.read('/_next/static/extra.js')).toBeNull();
    expect(paired.read('/pair/')).toBeNull();
    expect(paired.manifest.csp).toContain("connect-src 'self'");
    writeFileSync(join(dir, 'p.js'), 'Compatibility details');
    expect(load).toThrow('Unsafe static export');
    rmSync(join(dir, 'p.js'));
    expect(load).toThrow('Unsafe static export');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
