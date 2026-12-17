import { afterEach, expect, it } from 'vitest';
import { mkdirSync, rmSync, writeFileSync, symlinkSync, readFileSync, renameSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { openWelcome, type Dashboard } from '../../packages/local/src/dashboard/operations.ts';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function directory() {
  const root = 'setup-' + randomUUID().slice(0, 16);
  mkdirSync(root, { mode: 0o700 });
  roots.push(root);
  return root;
}
const gate = () => ({
  session: randomUUID(),
  signal: new AbortController().signal,
  valid: () => true,
});
it('starts without credentials or a project and keeps setup separate from library authority', async () => {
  let foreground = true;
  const service = await openWelcome(undefined, () => foreground);
  expect(await service.check()).toMatchObject({
    project: 'start',
    reason: 'setup',
    history: false,
  });
  const tab = gate();
  await expect(service.discover!(tab, { source: 'workspace' })).rejects.toMatchObject({
    status: 404,
  });
  expect(await service.list()).toMatchObject({ items: [] });
  expect(() => service.preview(tab, 'pin', null, 0)).toThrow(
    expect.objectContaining({ status: 404 }),
  );
  const first = await service.discover!(tab, { source: 'checkout' });
  expect(first).toMatchObject({
    source: 'checkout',
    application: 'store',
    database: 'orders',
    config: 'sample',
  });
  await expect(service.discover!(gate(), { handle: first.handle })).rejects.toMatchObject({
    status: 404,
  });
  expect(await service.discover!(tab, { handle: first.handle })).toEqual(first);
  const second = await service.discover!(tab, { source: 'reservation' });
  expect(second).toMatchObject({ application: 'inventory', database: 'stock' });
  await expect(service.discover!(tab, { handle: first.handle })).rejects.toMatchObject({
    status: 404,
  });
  service.revoke(tab.session);
  await expect(service.discover!(tab, { handle: second.handle })).rejects.toMatchObject({
    status: 404,
  });
  foreground = false;
  await expect(service.discover!(tab, { source: 'reservation' })).rejects.toMatchObject({
    status: 401,
  });
  await service.close();
});
it('reads only bounded static declarations, rejects substitution and never exposes credentials', async () => {
  const root = directory();
  const pkg = join(root, 'package.json');
  const cfg = join(root, 'freezeci.yaml');
  writeFileSync(
    pkg,
    JSON.stringify({
      name: 'checkout',
      scripts: { postinstall: 'never-run' },
      devDependencies: { '@playwright/test': '1', pg: '1' },
    }),
  );
  writeFileSync(
    join(root, 'compose.yaml'),
    'services:\n  orders:\n    image: postgres:17\n  store:\n    build: .\n',
  );
  const tab = gate();
  const host: Dashboard = await openWelcome(root, () => true);
  try {
    const initial = await host.discover!(tab, { source: 'workspace' });
    expect(initial).toMatchObject({ name: 'checkout', config: 'absent', supported: true });
    const original = readFileSync('docs/examples/checkout.yaml', 'utf8');
    writeFileSync(cfg, original);
    await expect(host.discover!(tab, { handle: initial.handle })).rejects.toMatchObject({
      status: 409,
    });
    const details = await host.discover!(tab, { source: 'workspace' });
    expect(details.config).toBe('aligned');
    expect(details.policy).toMatchObject({
      days: 7,
      boundary: 30000,
      mocks: 0,
      sources: { days: 'project', trace: 'project', mocks: 'project' },
    });
    expect(JSON.stringify(details)).not.toMatch(
      /credential|never-run|test-db-reader|freezeci\.yaml/,
    );
    expect(await host.discover!(tab, { handle: details.handle })).toEqual(details);
    expect(readFileSync(cfg, 'utf8')).toBe(original);
    writeFileSync(
      cfg,
      original
        .replace('  trace: excluded\n', '')
        .replace('  unpinnedDays: 7\n', '')
        .replace('  mocks: []', '  mocks: [mailer]'),
    );
    const defaults = await host.discover!(tab, { source: 'workspace' });
    expect(defaults.policy).toMatchObject({
      days: 7,
      trace: 'excluded',
      mocks: 1,
      sources: { days: 'default', trace: 'default', mocks: 'project', ci: 'project' },
    });
    expect(JSON.stringify(defaults)).not.toContain('mailer');
    const replacement = join(root, 'new.json');
    writeFileSync(replacement, readFileSync(pkg));
    renameSync(replacement, pkg);
    await expect(host.discover!(tab, { handle: defaults.handle })).rejects.toMatchObject({
      status: 409,
    });
    const fresh = await host.discover!(tab, { source: 'workspace' });
    rmSync(cfg);
    symlinkSync('package.json', cfg);
    await expect(host.discover!(tab, { handle: fresh.handle })).rejects.toMatchObject({
      status: 422,
    });
    await expect(openWelcome('../escape', () => true)).rejects.toMatchObject({ status: 422 });
  } finally {
    await host.close();
  }
});
