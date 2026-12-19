import { it, expect, vi } from 'vitest';
import {
  workspace,
  destinations,
  commands,
  shortcut,
  connection,
  problem,
  boundary,
} from '../../frontend/apps/local-ui/src/foundation.ts';
import { Refused, type Client } from '../../frontend/apps/local-ui/src/client.ts';
import { appearance, row } from './fixture.ts';
import type { Wire } from '../../frontend/packages/contracts/dist/descriptor.js';

function fixture(saveBarrier?: Promise<void>) {
  const token = 'a'.repeat(64);
  const cap: Wire['Capabilities'] = {
    reason: 'ready',
    history: false,
    workingCopies: false,
    canPin: true,
    project: 'checkout',
    target: token,
    epoch: 'b'.repeat(64),
    views: [],
    now: 1,
    expires: 10000,
    idleUntil: 9000,
    leaseMs: 5000,
    nonces: [token],
  };
  const project = {
    source: 'paired',
    scope: token,
    project: cap.project,
    epoch: cap.epoch,
    checkedAt: 1,
  } as const;
  const summary: Wire['Overview'] = {
    ...project,
    health: 'ready',
    reason: cap.reason,
    copies: null,
    disk: { source: 'none', checkedAt: 1, status: 'unknown', reason: 'not-inspected' },
    activity: { source: 'receipts', checkedAt: 1, observed: 0, more: false },
  };
  const current = appearance();
  let saved = current;
  const values = { ...current.values, theme: 'Carbon' as const };
  const client = {
    investigation: vi.fn<Client['investigation']>(),
    components: vi.fn<Client['components']>(),
    component: vi.fn<Client['component']>(),
    list: vi.fn<Client['list']>(),
    diagnostics: vi.fn<Client['diagnostics']>(),
    report: vi.fn<Client['report']>(),
    storage: vi.fn<Client['storage']>(),
    dependencies: vi.fn<Client['dependencies']>(),
    configuration: vi.fn<Client['configuration']>(),
    discover: vi.fn<Client['discover']>(),
    canSubmit: vi.fn(() => true),
    checkpoints: vi.fn<Client['checkpoints']>(),
    environments: vi.fn<Client['environments']>(),
    saved: vi.fn<Client['saved']>(),
    search: vi.fn<Client['search']>(),
    projects: vi.fn<Client['projects']>().mockResolvedValue(project),
    overview: vi.fn<Client['overview']>().mockResolvedValue(summary),
    preferences: vi.fn<Client['preferences']>(async () => structuredClone(saved)),
    validate: vi.fn<Client['validate']>(async (_, draft) => ({
      ...draft,
      validation: token,
      changed: ['theme'],
    })),
    save: vi.fn<Client['save']>(async (_, draft) => {
      saved = { ...saved, values: draft.values, revision: 'c'.repeat(64), source: 'saved' };
      if (saveBarrier) await saveBarrier;
      return structuredClone(saved);
    }),
    ensure: vi.fn<Client['ensure']>(),
    epoch: vi.fn(() => cap.epoch),
    deadline: vi.fn(() => 5000),
  };
  const context = {
    client,
    clock: vi.fn(() => 10),
    isSuspended: vi.fn(() => false),
    mask: vi.fn(),
    lost: vi.fn(),
    pause: vi.fn(async () => {}),
    hint: vi.fn(),
  };
  const ui = workspace(context, cap);
  const draft = async () => {
    await ui.preferences();
    ui.preview(values);
  };
  return { context, ui, cap, project, summary, current, values, client, draft };
}

it('E0 keeps all reserved routes inert and never grants a write through navigation', () => {
  const { ui, cap, client } = fixture();
  expect(new Set(Object.values(destinations)).size).toBe(15);
  expect(Object.values(destinations).every((path) => /^\/[a-z]+\/$/.test(path))).toBe(true);
  expect(ui.current()).toBe('C02');
  expect(() => ui.select('investigations')).toThrow(Refused);
  expect(commands({ ...cap, history: true })).toContainEqual(
    expect.objectContaining({ id: 'investigations', page: 'C03', purpose: 'read', enabled: true }),
  );
  expect(ui.select('preferences')).toMatchObject({ purpose: 'read', page: 'C15' });
  expect(ui.current()).toBe('C15');
  expect(ui.select('pin').purpose).toBe('review');
  expect(ui.select('cancel', { ...row(), cancellable: true }).purpose).toBe('review');
  expect(ui.select('reconcile', { ...row(), recoverable: true }).purpose).toBe('review');
  expect(
    commands({ ...cap, reason: 'hold', canPin: false }).find((c) => c.id === 'pin'),
  ).toMatchObject({ enabled: false, reason: 'hold' });
  expect(() => ui.select('cancel')).toThrow(Refused);
  expect(() => ui.select('/settings/?id=x' as 'pin')).toThrow(Refused);
  expect(client.save).not.toHaveBeenCalled();
  expect(client.validate).not.toHaveBeenCalled();
  expect(ui.matches(cap)).toBe(true);
  for (const change of [
    { project: 'reservation' as const },
    { epoch: 'x' },
    { target: 'y' },
    { reason: 'hold' as const },
    { history: true },
    { canPin: false },
  ])
    expect(ui.matches({ ...cap, ...change })).toBe(false);
});
it('keeps project history behind explicit scope and a current history or overview selection', async () => {
  const { context, ui, cap, client, project } = fixture();
  const query: Wire['InvestigationSearch'] = {
    branch: null,
    test: null,
    term: null,
    pullRequest: null,
    revision: null,
    repository: null,
    run: null,
    trust: null,
    status: 'failed',
    pinned: null,
    availability: null,
    completeness: null,
    retention: null,
    collection: null,
    from: null,
    through: null,
    limit: 4,
    cursor: null,
  };
  const denied = { status: 404 };
  ui.select('overview');
  await expect(ui.search(query)).rejects.toMatchObject(denied);
  const enrolled = workspace(context, { ...cap, history: true });
  await expect(enrolled.search(query)).rejects.toMatchObject(denied);
  expect(client.search).not.toHaveBeenCalled();
  client.search.mockResolvedValue({ ...project, items: [], next: null, observedAt: 1 });
  client.canSubmit.mockReturnValueOnce(false);
  for (const item of ['overview', 'investigations'] as const) {
    enrolled.select(item);
    expect((await enrolled.search(query)).items).toEqual([]);
    enrolled.select('activity');
    await expect(enrolled.inspect('unavailable')).rejects.toMatchObject(denied);
  }
  expect(context.pause).toHaveBeenCalledWith(200, expect.any(AbortSignal));
  expect(client.search).toHaveBeenCalledTimes(2);
  enrolled.select('overview');
  client.canSubmit.mockReturnValue(false);
  await expect(enrolled.search(query)).rejects.toMatchObject({ status: 429 });
  expect(client.search).toHaveBeenCalledTimes(2);
  expect(client.investigation).not.toHaveBeenCalled();
  const setup = workspace(context, { ...cap, reason: 'setup', canPin: false });
  await expect(setup.discover({ source: 'checkout' })).rejects.toMatchObject({ status: 429 });
  expect(client.discover).not.toHaveBeenCalled();
  client.canSubmit.mockReturnValue(true).mockReturnValueOnce(false);
  context.pause.mockClear();
  client.discover.mockRejectedValue(new Refused(404));
  await expect(setup.discover({ source: 'checkout' })).rejects.toMatchObject(denied);
  expect(context.pause).toHaveBeenCalledWith(200, expect.any(AbortSignal));
  expect(client.discover).toHaveBeenCalledTimes(1);
  client.canSubmit.mockReturnValue(false);
  await expect(setup.discover({ handle: 'unavailable' })).rejects.toMatchObject(denied);
  expect(client.discover).toHaveBeenCalledTimes(2);
  enrolled.select('preferences');
  await expect(enrolled.search(query)).rejects.toMatchObject(denied);
});
it('denies reads outside their active surface before contacting the paired client', async () => {
  const { context, ui, cap, client } = fixture();
  const enrolled = workspace(context, { ...cap, history: true, workingCopies: true });
  const history = workspace(context, { ...cap, history: true });
  const filter = { health: true, operations: false, copies: false, resources: false };
  const handle = '00000000-0000-4000-8000-000000000001';
  const draft: Wire['Configuration'] = {
    handle,
    selector: 'checkout',
    days: 7,
    limit: 1000000,
    timeout: 30000,
    ci: 'disabled',
    trace: 'excluded',
    retry: false,
  };
  const denied = { status: 404 };
  for (const desk of [ui, history, enrolled]) {
    desk.select('activity');
    await expect(desk.environments()).rejects.toMatchObject(denied);
    await expect(desk.checkpoints()).rejects.toMatchObject(denied);
    await expect(desk.workbench(true)).rejects.toMatchObject(denied);
    await expect(desk.diagnostics()).rejects.toMatchObject(denied);
    await expect(desk.report(filter)).rejects.toMatchObject(denied);
    await expect(desk.recoveryPage('')).rejects.toMatchObject(denied);
    await expect(desk.storage()).rejects.toMatchObject(denied);
    await expect(desk.dependencies()).rejects.toMatchObject(denied);
    await expect(desk.saved()).rejects.toMatchObject(denied);
    await expect(desk.discover({ handle })).rejects.toMatchObject(denied);
    await expect(desk.configuration(draft)).rejects.toMatchObject(denied);
    await expect(desk.attemptActivity(handle, true)).rejects.toMatchObject(denied);
    await expect(desk.component(handle, cap.target, handle)).rejects.toMatchObject(denied);
  }
  enrolled.select('overview');
  await expect(enrolled.saved()).rejects.toMatchObject(denied);
  enrolled.select('settings');
  await expect(enrolled.report(filter)).rejects.toMatchObject(denied);
  await expect(enrolled.recoveryPage('')).rejects.toMatchObject(denied);
  expect(() => history.select('environments')).toThrow(Refused);
  expect(() => history.select('workbench')).toThrow(Refused);
  const setup = { ...cap, reason: 'setup' as const, canPin: false };
  expect(commands(setup)).toEqual([]);
  await expect(workspace(context, setup).configuration(draft)).rejects.toMatchObject(denied);
  for (const method of [
    client.environments,
    client.checkpoints,
    client.list,
    client.diagnostics,
    client.report,
    client.storage,
    client.dependencies,
    client.saved,
    client.discover,
    client.configuration,
    client.component,
    client.canSubmit,
  ])
    expect(method).not.toHaveBeenCalled();
  expect(context.lost).not.toHaveBeenCalled();
});

it('keeps history independent of copy permissions and rejects an unrelated copy before reading activity', async () => {
  const { context, client, cap, project } = fixture();
  const attempt = '00000000-0000-4000-8000-000000000002';
  const history = workspace(context, { ...cap, history: true });
  history.select('investigations');
  await expect(history.attemptActivity(attempt, false)).resolves.toEqual({
    attempt,
    copies: null,
    activity: null,
  });
  expect(client.environments).not.toHaveBeenCalled();
  const desk = workspace(context, { ...cap, history: true, workingCopies: true });
  desk.select('investigations');
  const current = { ...project, attempt, checkpoints: false, items: [], more: false };
  client.environments
    .mockResolvedValueOnce({ ...current, attempt: '00000000-0000-4000-8000-000000000003' })
    .mockResolvedValue(current);
  await expect(desk.attemptActivity(attempt, true)).rejects.toMatchObject({ status: 409 });
  expect(client.list).not.toHaveBeenCalled();
  client.list.mockResolvedValue({ items: [], next: null });
  await expect(desk.attemptActivity(attempt, true)).resolves.toEqual({
    attempt,
    copies: current,
    activity: { items: [], next: null },
  });
  expect(client.list).toHaveBeenCalledOnce();
  desk.select('diagnostics');
  client.canSubmit.mockReturnValue(false);
  context.clock.mockReturnValue(4900);
  await expect(
    desk.report({ health: true, operations: false, copies: false, resources: false }),
  ).rejects.toMatchObject({ status: 429 });
  expect(context.pause).not.toHaveBeenCalled();
  expect(client.report).not.toHaveBeenCalled();
});

it('E0 suppresses shortcuts in editors, composition and competing chords', () => {
  const key = {
    key: 'K',
    ctrlKey: true,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    repeat: false,
    defaultPrevented: false,
    isComposing: false,
  };
  expect(shortcut(key, false, 'k')).toBe(true);
  expect(shortcut({ ...key, ctrlKey: false, metaKey: true }, false, 'k')).toBe(true);
  expect(shortcut(key, true, 'k')).toBe(false);
  for (const invalid of [null, '', 'ab', 'j']) expect(shortcut(key, false, invalid)).toBe(false);
  for (const option of [
    'metaKey',
    'shiftKey',
    'altKey',
    'repeat',
    'defaultPrevented',
    'isComposing',
  ])
    expect(shortcut({ ...key, [option]: true }, false, 'k')).toBe(false);
});
it('E0 separates internet reports, loopback state and bounded failures', () => {
  expect(connection('paired', false)).toEqual({ host: 'paired', internet: 'reported-offline' });
  expect(connection('unreachable', true).internet).toBe('reported-online');
  expect(connection('expired', undefined).internet).toBe('unknown');
  for (const [code, reason] of [
    [401, 'expired'],
    [403, 'denied'],
    [404, 'denied'],
    [409, 'changed'],
    [429, 'busy'],
    [503, 'unavailable'],
    [0, 'incompatible'],
  ] as const)
    expect(problem(new Refused(code))).toBe(reason);
  for (const err of [new Refused(503), new Refused(0), Error()])
    expect(problem(err, true)).toBe('unknown-write');
  const state = boundary();
  state.record('page', new TypeError());
  state.record('page', new Refused(403));
  state.record('feature', new Refused(404));
  state.record('component', Error());
  expect(state.failure('page')).toBe('unreachable');
  expect(state.failure('feature')).toBe('denied');
  expect(state.failure('component')).toBe('interrupted');
  state.recovered('feature');
  expect(state.failure('feature')).toBeUndefined();
  expect(state.failure('component')).toBe('interrupted');
  state.clear();
  expect(state.failure('page')).toBeUndefined();
});
it('E0 aborts superseded reads, rejects late responses and expires without a retry', async () => {
  const { ui, client, project, context, summary } = fixture();
  let release!: (v: typeof summary) => void;
  client.overview.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  const stale = ui.overview();
  expect(await ui.projects()).toEqual(project);
  expect(client.overview.mock.calls[0]![1]?.aborted).toBe(true);
  release(summary);
  await expect(stale).rejects.toMatchObject({ name: 'AbortError' });
  client.overview.mockRejectedValue(new Refused(429));
  await expect(ui.overview()).rejects.toMatchObject({ status: 429 });
  expect(context.pause).toHaveBeenCalledTimes(2);
  expect(ui.failure('page')).toBe('busy');
  client.overview.mockResolvedValueOnce(summary);
  expect(await ui.overview()).toEqual(summary);
  expect(ui.failure('page')).toBeUndefined();
  context.clock.mockReturnValue(4999);
  await expect(ui.overview()).rejects.toMatchObject({ status: 429 });
  expect(context.pause).toHaveBeenCalledTimes(2);
  context.clock.mockReturnValue(5000);
  expect(() => ui.current()).toThrow(Refused);
  expect(context.mask).toHaveBeenCalledTimes(1);
  expect(context.lost).toHaveBeenCalledTimes(1);
  ui.dispose();
  expect(() => ui.current()).toThrow(Refused);
});
it('E0 isolates two tabs and clears a dirty draft, selection and pending work on authority loss', async () => {
  for (const code of [0, 401, 403]) {
    const a = fixture(),
      b = fixture();
    await a.draft();
    a.client.projects.mockRejectedValue(new Refused(code));
    await expect(a.ui.projects()).rejects.toMatchObject({ status: code });
    expect(a.context.mask).toHaveBeenCalledOnce();
    expect(a.context.lost).toHaveBeenCalledOnce();
    expect(() => a.ui.preview(a.values)).toThrow(Refused);
    expect((await b.ui.preferences()).draft).toBeNull();
    expect(b.context.mask).not.toHaveBeenCalled();
  }
  for (const purpose of ['overview', 'projects'] as const) {
    const x = fixture();
    x.client[purpose].mockResolvedValueOnce({ ...x.summary, project: 'reservation' });
    await expect(x.ui[purpose]()).rejects.toMatchObject({ status: 0 });
    expect(x.context.lost).toHaveBeenCalledOnce();
  }
  const broken = fixture();
  broken.client.projects.mockRejectedValueOnce(new TypeError());
  await expect(broken.ui.projects()).rejects.toThrow(TypeError);
  expect(broken.context.mask).toHaveBeenCalledOnce();
  const { ui, client } = fixture();
  client.epoch.mockReturnValue('stale');
  expect(() => ui.current()).toThrow(Refused);
});
it('E0 validates locally first, confirms one normalized preview and consumes it once', async () => {
  let release!: () => void;
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { ui, draft, context, client, values, cap } = fixture(barrier);
  await expect(ui.validate()).rejects.toMatchObject({ status: 409 });
  await expect(ui.save()).rejects.toMatchObject({ status: 409 });
  expect(() => ui.preview(values)).toThrow(Refused);
  await draft();
  expect(() => ui.preview({ ...values, split: 300 })).toThrow(Refused);
  expect(() => ui.select('overview')).toThrow(Refused);
  expect(client.validate).not.toHaveBeenCalled();
  const reply = await ui.validate();
  context.isSuspended.mockReturnValue(true);
  await expect(ui.save()).rejects.toMatchObject({ status: 503 });
  expect(client.save).not.toHaveBeenCalled();
  context.isSuspended.mockReturnValue(false);
  reply.values.theme = 'Frost';
  const save = ui.save();
  expect(() => ui.preview(values)).toThrow(Refused);
  expect(() => ui.select('overview')).toThrow(Refused);
  await expect(ui.validate()).rejects.toMatchObject({ status: 429 });
  expect(() => ui.discard()).toThrow(Refused);
  release();
  expect((await save).values).toEqual(values);
  expect(client.save).toHaveBeenCalledExactlyOnceWith(
    cap.target,
    expect.objectContaining({ values }),
    expect.any(AbortSignal),
  );
  expect(context.hint).toHaveBeenCalledExactlyOnceWith();
  await expect(ui.save()).rejects.toMatchObject({ status: 409 });
  expect((await ui.preferences()).outcome).toBe('current');
  await expect(ui.validate()).rejects.toMatchObject({ status: 409 });
  ui.dispose();
  ui.invalidate('changed');
  expect(ui.matches(cap)).toBe(false);
});
it('E0 retains conflicting drafts across invalidation without sharing payloads', async () => {
  const { ui, draft, client, values } = fixture();
  await draft();
  ui.invalidate({ key: 'private' });
  await ui.validate();
  ui.invalidate('changed');
  await expect(ui.save()).rejects.toMatchObject({ status: 409 });
  expect(await ui.preferences()).toMatchObject({ outcome: 'review', draft: values });
  await expect(ui.validate()).rejects.toMatchObject({ status: 409 });
  ui.discard();
  await draft();
  client.validate.mockRejectedValueOnce(new Refused(409));
  await expect(ui.validate()).rejects.toMatchObject({ status: 409 });
  expect(ui.failure('component')).toBe('changed');
  expect(client.save).not.toHaveBeenCalled();
  ui.discard();
  await draft();
  const other = fixture();
  await other.draft();
  other.client.validate.mockImplementationOnce(async (_, input) => ({
    ...input,
    changed: ['density'],
    validation: 'a'.repeat(64),
  }));
  await expect(other.ui.validate()).rejects.toMatchObject({ status: 0 });
  expect(other.context.lost).toHaveBeenCalledOnce();
  expect(other.client.save).not.toHaveBeenCalled();
  client.validate.mockResolvedValueOnce({ revision: 'z', changed: [], values, validation: 'x' });
  await expect(ui.validate()).rejects.toMatchObject({ status: 0 });
  expect(() => ui.current()).toThrow(Refused);
});
it('E0 compares authoritative state after lost or interrupted save without replay', async () => {
  for (const matches of [true, false]) {
    const { ui, draft, client, values, current } = fixture();
    await draft();
    await ui.validate();
    client.save.mockRejectedValueOnce(new TypeError());
    await expect(ui.save()).rejects.toThrow(TypeError);
    expect(ui.failure('feature')).toBe('unknown-write');
    await ui.projects();
    expect(ui.failure('feature')).toBe('unknown-write');
    expect(() => ui.discard()).toThrow(Refused);
    expect(() => ui.preview(values)).toThrow(Refused);
    expect(() => ui.select('overview')).toThrow(Refused);
    await expect(ui.validate()).rejects.toMatchObject({ status: 409 });
    await expect(ui.save()).rejects.toMatchObject({ status: 409 });
    client.preferences.mockResolvedValueOnce(matches ? { ...current, values } : current);
    expect((await ui.preferences()).outcome).toBe(matches ? 'matches' : 'different');
    expect(ui.failure('feature')).toBeUndefined();
    expect(client.save).toHaveBeenCalledOnce();
    ui.discard();
    ui.dispose();
  }
});
it('E0 never retries a validation or a write after a hint, conflict or shutdown', async () => {
  const { ui, draft, client, context } = fixture();
  await draft();
  const validating = ui.validate();
  ui.invalidate('changed');
  await expect(validating).rejects.toMatchObject({ status: 409 });
  ui.discard();
  await draft();
  await ui.validate();
  expect(ui.failure('component')).toBeUndefined();
  client.save.mockResolvedValueOnce({
    ...appearance(),
    source: 'saved',
    revision: 'x',
    values: { ...appearance().values, theme: 'Carbon' },
  });
  const delayed = ui.save();
  ui.invalidate('changed');
  await expect(delayed).rejects.toMatchObject({ status: 409 });
  expect(() => ui.preview(appearance().values)).toThrow(Refused);
  await ui.preferences();
  ui.discard();
  await draft();
  await ui.validate();
  client.save.mockRejectedValueOnce(new Refused(409));
  await expect(ui.save()).rejects.toMatchObject({ status: 409 });
  expect(context.pause).not.toHaveBeenCalled();
  ui.discard();
  await draft();
  await ui.validate();
  const save = ui.save();
  ui.dispose();
  await expect(save).rejects.toMatchObject({ name: 'AbortError' });
  expect(context.hint).not.toHaveBeenCalled();
});
