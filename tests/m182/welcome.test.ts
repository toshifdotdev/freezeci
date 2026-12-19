import { afterEach, expect, it, vi } from 'vitest';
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
    workingCopies: false,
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
it('fences a pending discovery on tab withdrawal and expires tickets without extending them on reads', async () => {
  await expect(openWelcome(undefined, () => false)).rejects.toMatchObject({ status: 401 });
  const service = await openWelcome(undefined, () => true);
  const time = vi.spyOn(performance, 'now').mockReturnValue(100);
  const tab = gate();
  try {
    const abort = new AbortController();
    const first = service.discover!({ ...tab, signal: abort.signal }, { source: 'checkout' });
    const overlap = service.discover!(tab, { source: 'reservation' });
    abort.abort();
    await Promise.all([
      expect(overlap).rejects.toMatchObject({ status: 429 }),
      expect(first).rejects.toMatchObject({ status: 401 }),
    ]);
    const ticket = await service.discover!(tab, { source: 'checkout' });
    time.mockReturnValue(300099);
    expect(await service.discover!(tab, { handle: ticket.handle })).toEqual(ticket);
    const other = gate();
    const recent = await service.discover!(other, { source: 'reservation' });
    time.mockReturnValue(300100);
    service.tick();
    await expect(service.discover!(tab, { handle: ticket.handle })).rejects.toMatchObject({
      status: 404,
    });
    expect(await service.discover!(other, { handle: recent.handle })).toEqual(recent);
    await expect(
      service.discover!({ ...other, valid: () => false }, { handle: recent.handle }),
    ).rejects.toMatchObject({ status: 401 });
    expect(service.exportMode(ticket.handle)).toBeNull();
    expect(service.canRestore(ticket.handle)).toBe(false);
    expect(service.pairedCapture(ticket.handle)).toBe(false);
  } finally {
    time.mockRestore();
    await service.close();
  }
  await expect(service.list()).rejects.toMatchObject({ status: 401 });
});

it('invalidates configuration previews after revocation, drift or unsupported edits without writing', async () => {
  const root = directory();
  const cfg = join(root, 'freezeci.yaml');
  const original = readFileSync('docs/examples/checkout.yaml', 'utf8');
  const tab = gate();
  const host = await openWelcome(root, () => true);
  const inspect = () => host.discover!(tab, { source: 'workspace' });
  const draft = {
    selector: null,
    ci: 'disabled',
    trace: 'excluded',
    days: 3,
    limit: 240000000,
    timeout: 10000,
    retry: false,
  } as const;
  try {
    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({ name: 'checkout', devDependencies: { '@playwright/test': '1', pg: '1' } }),
    );
    writeFileSync(
      join(root, 'compose.yaml'),
      'services:\n  orders:\n    image: postgres:17\n  store:\n    build: .\n',
    );
    const empty = await inspect();
    await expect(
      host.configuration!(tab, { ...draft, handle: empty.handle }),
    ).rejects.toMatchObject({ status: 422 });
    await expect(host.discover!(tab, { handle: empty.handle })).rejects.toMatchObject({
      status: 404,
    });
    const stale = await inspect();
    writeFileSync(cfg, original);
    await expect(
      host.configuration!(tab, { ...draft, handle: stale.handle }),
    ).rejects.toMatchObject({ status: 409 });
    const fresh = await inspect();
    const input = { ...draft, handle: fresh.handle };
    const pending = host.configuration!(tab, input);
    const overlap = host.configuration!(tab, input);
    host.revoke(tab.session);
    await Promise.all([
      expect(overlap).rejects.toMatchObject({ status: 429 }),
      expect(pending).rejects.toMatchObject({ status: 404 }),
    ]);
    const next = await inspect();
    await expect(
      host.configuration!(tab, { ...draft, handle: next.handle, selector: 'another' }),
    ).rejects.toMatchObject({ status: 422 });
    expect(readFileSync(cfg, 'utf8')).toBe(original);
    const conflict = original.replace('project: checkout', 'project: another');
    expect(conflict).not.toBe(original);
    writeFileSync(cfg, conflict);
    const mismatch = await inspect();
    expect(mismatch.config).toBe('conflict');
    await expect(
      host.configuration!(tab, { ...draft, handle: mismatch.handle }),
    ).rejects.toMatchObject({ status: 422 });
    expect(readFileSync(cfg, 'utf8')).toBe(conflict);
  } finally {
    await host.close();
  }
});

it('rejects unsupported drafts, withdrawn approval and a replacement directory with identical declarations', async () => {
  const root = directory();
  const moved = root + '-previous';
  const manifest = JSON.stringify({
    name: 'checkout',
    devDependencies: { '@playwright/test': '1', pg: '1' },
  });
  writeFileSync(join(root, 'package.json'), manifest);
  const host = await openWelcome(root, () => true);
  const tab = gate();
  const inspect = () => host.discover!(tab, { source: 'workspace' });
  const draft = {
    selector: 'submit-order',
    ci: 'disabled',
    trace: 'excluded',
    days: 3,
    limit: 240000000,
    timeout: 10000,
    retry: false,
  } as const;
  try {
    const unsupported = await inspect();
    expect(unsupported).toMatchObject({ supported: false, application: null, database: null });
    await expect(
      host.configuration!(tab, { ...draft, handle: unsupported.handle }),
    ).rejects.toMatchObject({ status: 422 });
    const compose = 'services:\n  orders:\n    image: postgres:17\n  store:\n    build: .\n';
    writeFileSync(join(root, 'compose.yaml'), compose);
    const current = await inspect();
    expect(current.supported).toBe(true);
    const request = { ...draft, handle: current.handle };
    await expect(
      host.configuration!({ ...tab, valid: () => false }, request),
    ).rejects.toMatchObject({ status: 401 });
    await expect(
      host.configuration!({ ...tab, signal: AbortSignal.abort() }, request),
    ).rejects.toMatchObject({ status: 401 });
    renameSync(root, moved);
    roots.push(moved);
    mkdirSync(root, { mode: 0o700 });
    writeFileSync(join(root, 'package.json'), manifest);
    writeFileSync(join(root, 'compose.yaml'), compose);
    await expect(inspect()).rejects.toMatchObject({ status: 422 });
    await expect(host.discover!(tab, { handle: current.handle })).rejects.toMatchObject({
      status: 404,
    });
    for (const path of [root, moved])
      expect(() => readFileSync(join(path, 'freezeci.yaml'))).toThrow(
        expect.objectContaining({ code: 'ENOENT' }),
      );
  } finally {
    await host.close();
  }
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
    const draft = {
      handle: initial.handle,
      selector: 'submit-order',
      ci: 'disabled',
      trace: 'excluded',
      days: 3,
      limit: 240000000,
      timeout: 10000,
      retry: false,
    } as const;
    await expect(host.configuration!(gate(), draft)).rejects.toMatchObject({ status: 404 });
    expect(await host.configuration!(tab, draft)).toMatchObject({
      effect: 'create',
      days: 3,
      selector: 'submit-order',
    });
    expect(() => readFileSync(cfg)).toThrow();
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
    const patch = { ...draft, handle: details.handle, selector: null };
    const unchanged = await host.configuration!(tab, { ...patch, days: 7 });
    expect(unchanged.effect).toBe('unchanged');
    await expect(host.configuration!(tab, { ...patch, retry: true })).rejects.toMatchObject({
      status: 422,
    });
    const renewed = await host.discover!(tab, { source: 'workspace' });
    patch.handle = renewed.handle;
    const review = await host.configuration!(tab, patch);
    expect(review.days).toBe(3);
    expect(JSON.stringify(review)).not.toMatch(
      /never-run|credential|test-db-reader|freezeci\.yaml/,
    );
    await expect(host.configuration!(tab, { ...patch, days: 8 })).rejects.toMatchObject({
      status: 422,
    });
    expect(readFileSync(cfg, 'utf8')).toBe(original);
    writeFileSync(
      cfg,
      original
        .replace('  trace: excluded\n', '')
        .replace('  unpinnedDays: 7\n', '')
        .replace('  mocks: []', '  mocks: [mailer]'),
    );
    const custom = await host.discover!(tab, { source: 'workspace' });
    expect(await host.configuration!(tab, { ...patch, handle: custom.handle })).toMatchObject({
      effect: 'patch',
    });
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
