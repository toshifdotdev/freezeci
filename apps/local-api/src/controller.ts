import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { ServerResponse } from 'node:http';
import type { Dashboard } from '@freezeci/local/dashboard';
import { dto, type Wire } from '@freezeci/contracts/local-web/v1/protected';
import { deny, token, type Message, type Sessions, type Tab } from './sessions.js';
import { payload, send, type Route } from './routes.js';

async function snapshot(api: Dashboard, auth: Sessions, overview = false) {
  try {
    return await api.check(overview);
  } catch (e) {
    if (e instanceof Error && 'status' in e && e.status === 401) auth.all();
    throw e;
  }
}
function remember(t: Tab, operation: string, snapshot: string, offset: number, now: number) {
  for (const [id, v] of t.cursors) if (v.until <= now) t.cursors.delete(id);
  while (t.cursors.size >= 256) t.cursors.delete(t.cursors.keys().next().value!);
  const key = token();
  t.cursors.set(key, { operation, snapshot, offset, until: now + 300000 });
  return key;
}
export function position(t: Tab, cursor: string, operation: string, snapshot: string, now: number) {
  if (!cursor) return 0;
  const v = t.cursors.get(cursor);
  if (!v || v.operation !== operation || v.snapshot !== snapshot || v.until <= now)
    deny(409, 'cursor');
  return v.offset;
}
export function replay(frames: Wire['Frame'][], after: number, operation: string) {
  if (frames.length > 128) deny(409, 'overflow');
  let size = 0;
  return frames.map((value, i) => {
    const frame = dto.Frame.parse(value);
    if (
      frame.sequence !== after + i + 1 ||
      frame.stream !== frame.operation ||
      frame.operation !== operation ||
      frame.terminal !== (frame.stage === 'finished') ||
      frame.receiptId !== (frame.terminal ? frame.operation : null)
    )
      deny(409, 'gap');
    const raw = 'data: ' + JSON.stringify(frame) + '\n\n';
    const n = Buffer.byteLength(raw);
    if (n > 8192 || (size += n) > 262144) deny(409, 'overflow');
    return raw;
  });
}
async function stream(
  res: ServerResponse,
  api: Dashboard,
  auth: Sessions,
  t: Tab,
  id: string,
  cursor: string,
) {
  const closed = new AbortController();
  const abort = () => closed.abort();
  res.once('close', abort);
  const signal = AbortSignal.any([closed.signal, t.abort.signal]);
  const epoch = t.epoch;
  let offset = position(t, cursor, id, t.epoch, auth.active(t));
  let heartbeat = performance.now() + 10000;
  function write(value: string) {
    auth.active(t);
    if (epoch !== t.epoch) deny(409, 'epoch');
    if (signal.aborted || res.destroyed || !res.write(value)) deny(429, 'backpressure');
  }
  try {
    while (!signal.aborted && !res.destroyed) {
      const { events, status } = await api.read(id);
      const now = auth.fence(t, await snapshot(api, auth));
      if (epoch !== t.epoch) deny(409, 'epoch');
      if (offset > events.length || events.length - offset > 128) deny(409, 'gap');
      const frames = replay(
        events.slice(offset).map((n) => ({
          ...n,
          v: 1,
          stream: id,
          operation: id,
          cursor: remember(t, id, t.epoch, n.sequence, now),
          receiptId: n.terminal ? (status.receipt?.id ?? null) : null,
        })),
        offset,
        id,
      );
      if (!res.headersSent) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no' });
        res.flushHeaders();
      }
      for (const frame of frames) {
        write(frame);
        offset++;
      }
      if (status.receipt || status.state === 'uncertain' || status.state === 'denied') break;
      if (performance.now() >= heartbeat) {
        write(': live\n\n');
        heartbeat = performance.now() + 10000;
      }
      await sleep(750, undefined, { signal });
    }
    if (!res.destroyed) res.end();
  } finally {
    res.off('close', abort);
    closed.abort();
  }
}
export function previewValid(valid: () => boolean, until: number, now: () => number) {
  return () => valid() && now() < until;
}
export function attemptHandles(handles: Map<string, string>) {
  const pageHandles = new Map(Array.from(handles, ([key, value]) => [value, key] as const));
  return function handleFor(capture: string) {
    const known = pageHandles.get(capture);
    if (known && handles.get(known) === capture) {
      handles.delete(known);
      handles.set(known, capture);
      return known;
    }
    while (handles.size >= 256) handles.delete(handles.keys().next().value!);
    const attempt = randomUUID();
    handles.set(attempt, capture);
    pageHandles.set(capture, attempt);
    return attempt;
  };
}
export async function handle(
  api: Dashboard,
  auth: Sessions,
  build: Wire['Build'],
  res: ServerResponse,
  name: Route,
  id: string,
  m: Message,
  timing?: {
    arrival: number;
    record: (total: number, activity: number, scope: number, projection: number) => void;
  },
) {
  if (name === 'version')
    return send(res, 'Version', {
      schema: 'freezeci.local-web.version/1',
      build,
      challenge: auth.challenge,
    });
  if (name === 'exchange') {
    const input = payload(m, 'Exchange');
    const issue = auth.beginExchange(input, m);
    const state = await snapshot(api, auth);
    if (res.destroyed) deny(401, 'disconnected');
    return send(res, 'Session', issue(state));
  }
  const deadline = performance.now() + 4000;
  const t = auth.authorize(m);
  if (m.scope && m.scope !== t.target) deny(404, 'scope');
  if (name === 'close') {
    auth.revoke(t.id);
    res.writeHead(204);
    res.end();
    return;
  }
  const quota = name === 'watch' ? 'streams' : name === 'capabilities' ? 'renewals' : 'reads';
  if (t[quota] >= (quota === 'streams' ? 2 : quota === 'renewals' ? 1 : 4)) deny(429, 'quota');
  t[quota]++;
  try {
    if (name === 'capabilities') {
      const views = m.views ? m.views.split(',') : [];
      for (const v of views) await api.latest(v);
      const state = await snapshot(api, auth);
      if (res.destroyed) deny(401, 'disconnected');
      return send(res, 'Capabilities', auth.renew(t, state, views));
    }
    const epoch = t.epoch;
    async function fence() {
      const state = await snapshot(api, auth);
      if (t.epoch !== epoch || res.destroyed) deny(409, 'epoch');
      return auth.fence(t, state);
    }
    if (name === 'configuration') {
      if (!api.configuration || !api.discover) deny(404, 'setup');
      await fence();
      const guard = auth.grant(t);
      const review = await api.configuration(
        { ...guard, valid: () => guard.valid() && !res.destroyed && performance.now() < deadline },
        payload(m, 'Configuration'),
      );
      const checkedAt = await fence();
      if (performance.now() >= deadline) deny(409, 'setup');
      return send(res, 'ConfigurationReview', { ...review, scope: t.target, epoch, checkedAt });
    }
    if (api.discover && name !== 'discover' && name !== 'config' && name !== 'list')
      deny(404, 'setup');
    if (name === 'discover' || name === 'config') {
      if (!api.discover) deny(404, 'setup');
      await fence();
      const gate = auth.grant(t);
      const info = await api.discover(
        { ...gate, valid: () => gate.valid() && !res.destroyed && performance.now() < deadline },
        name === 'config' ? { handle: id } : payload(m, 'Discovery'),
      );
      const checkedAt = await fence();
      if (performance.now() >= deadline) deny(409, 'setup');
      return send(res, 'Candidate', { ...info, scope: t.target, epoch, checkedAt });
    }
    if (name === 'projects' || name === 'overview') {
      const started = timing ? performance.now() : 0;
      const list = name === 'overview' ? await api.list() : null;
      const listed = timing ? performance.now() : 0;
      const state = await snapshot(api, auth, name === 'overview');
      if (t.epoch !== epoch || res.destroyed) deny(409, 'epoch');
      const checkedAt = auth.fence(t, state);
      const checked = timing ? performance.now() : 0;
      const summary = {
        scope: t.target,
        epoch,
        checkedAt,
        source: 'paired' as const,
        project: state.project,
      };
      if (!list) return send(res, 'Projects', summary);
      if (timing) {
        res.once('finish', () => {
          const finished = performance.now();
          if (res.statusCode === 200) {
            timing.record(
              finished - timing.arrival,
              listed - started,
              checked - listed,
              finished - checked,
            );
          }
        });
      }
      const facts = state.history && state.observation;
      const available = facts ? facts.availableMiB : null;
      return send(res, 'Overview', {
        ...summary,
        health: state.reason === 'hold' ? 'unavailable' : 'ready',
        reason: state.reason,
        disk:
          available === null
            ? {
                source: 'none',
                checkedAt,
                status: 'unknown',
                reason: facts ? 'unavailable' : 'not-inspected',
              }
            : { source: 'filesystem', status: 'observed', checkedAt, availableMiB: available },
        copies: facts
          ? {
              source: 'receipts',
              checkedAt,
              retained: facts.retained,
              lastRunning: facts.lastRunning,
              attention: facts.attention,
            }
          : null,
        activity: {
          source: 'receipts',
          checkedAt,
          observed: Math.min(list.items.length, 50),
          more: list.items.length > 50,
        },
      });
    }
    await fence();
    const gate = auth.grant(t);
    if (name === 'diagnostics' || name === 'report') {
      const filter = name === 'report' ? payload(m, 'DiagnosticSelection') : undefined;
      if (filter && !Object.values(filter).some(Boolean)) deny(400, 'selection');
      const items = !filter || filter.operations ? (await api.list()).items : [];
      const state = await snapshot(api, auth, !filter || filter.resources || filter.copies);
      const support =
        (state.reason === 'ready' || state.reason === 'pinned') && api.support?.mode === 'support'
          ? api.support
          : undefined;
      if (!state.history) deny(404, 'metadata');
      if (t.epoch !== epoch || res.destroyed || performance.now() >= deadline) deny(409, 'epoch');
      const common = {
        scope: t.target,
        epoch,
        source: 'paired' as const,
        project: state.project,
        checkedAt: auth.fence(t, state),
      };
      if (filter && support) {
        const receipt = await support.preview(
          gate,
          t.revision,
          filter,
          () => !res.destroyed && performance.now() < deadline,
        );
        await fence();
        return send(res, 'DiagnosticReport', { ...common, ...receipt });
      }
      const operations = {
        unknown: items.filter((r) => r.state === 'uncertain').length,
        failed: items.filter((r) => r.state === 'failed').length,
        active: items.filter((r) => r.state === 'queued' || r.state === 'started').length,
      };
      const availableMiB = state.observation?.availableMiB ?? null,
        attention = state.observation?.attention ?? null;
      if (filter)
        return send(res, 'DiagnosticReport', {
          ...common,
          review: null,
          fields: {
            operations: filter.operations ? operations : null,
            availableMiB: filter.resources ? availableMiB : null,
            copiesNeedingAttention: filter.copies ? attention : null,
            health: filter.health ? state.reason : null,
          },
        });
      auth.sweep();
      const sessions = auth.ids().length;
      return send(res, 'Diagnostics', {
        ...common,
        checkedAt: auth.fence(t, state),
        access: {
          sessions,
          idleUntil: t.idle,
          expires: t.absolute,
          workingCopies: state.workingCopies,
        },
        ...operations,
        availableMiB,
        attention,
        reason: state.reason,
      });
    }
    if (name === 'storage' || name === 'dependencies') {
      const connected = () => !res.destroyed && performance.now() < deadline;
      if (name === 'dependencies') {
        const selected = payload(m, 'StorageSelection');
        if (selected.target !== t.target || selected.epoch !== epoch) deny(409, 'scope');
      }
      const data =
        name === 'storage'
          ? await api.storage(gate, t.revision, connected)
          : await api.dependencies(gate, t.revision, connected);
      const state = await snapshot(api, auth);
      if (!connected() || t.epoch !== epoch || !state.history) deny(409, 'epoch');
      const common = {
        scope: t.target,
        project: state.project,
        source: 'paired' as const,
        epoch,
        checkedAt: auth.fence(t, state),
      };
      return 'parts' in data
        ? send(res, 'Dependencies', { ...common, ...data })
        : send(res, 'Storage', { ...common, ...data });
    }
    if (name === 'investigation' || name === 'components' || name === 'component') {
      const selected = name === 'component' ? t.components?.get(id) : undefined;
      const attempt = name === 'component' ? selected?.attempt : id;
      if (!attempt) deny(404, 'metadata');
      const capture = t.attempts?.get(attempt);
      if (!capture) deny(404, 'metadata');
      const { components, ...summary } = await api.inspect(
        gate,
        t.revision,
        capture,
        () => !res.destroyed && performance.now() < deadline,
      );
      const state = await snapshot(api, auth);
      if (t.epoch !== epoch || res.destroyed || performance.now() >= deadline) deny(409, 'epoch');
      const checkedAt = auth.fence(t, state);
      if (t.attempts?.get(attempt) !== capture) deny(409, 'metadata');
      const base = {
        scope: t.target,
        epoch,
        checkedAt,
        source: 'paired' as const,
        project: state.project,
        attempt,
        manifest: summary.manifest,
      };
      if (name === 'investigation')
        return send(res, 'Investigation', {
          ...summary,
          ...base,
          reviewExport: api.exportMode(capture),
          reviewRestore: api.canRestore(capture),
        });
      if (name === 'component') {
        if (
          !selected ||
          t.components?.get(id) !== selected ||
          selected.manifest !== summary.manifest
        )
          deny(409, 'metadata');
        const entry = components.find((c) => c.id === selected.component);
        if (!entry) deny(404, 'metadata');
        const { id: internal, ...item } = entry;
        if (internal !== selected.component) deny(404, 'metadata');
        return send(res, 'Component', { ...base, ...item, component: id });
      }
      const handles = (t.components ??= new Map());
      const items = components.map(({ id: internal, ...item }) => {
        const previous = [...handles].find(
          ([, known]) =>
            known.attempt === attempt &&
            known.component === internal &&
            known.manifest === summary.manifest,
        );
        if (previous) handles.delete(previous[0]);
        while (handles.size >= 256) handles.delete(handles.keys().next().value!);
        const component = previous?.[0] ?? randomUUID();
        handles.set(
          component,
          previous?.[1] ?? { attempt, component: internal, manifest: summary.manifest },
        );
        return { ...item, component };
      });
      return send(res, 'Components', { ...base, items });
    }
    if (name === 'findings' || name === 'channels' || name === 'facts' || name === 'comparison') {
      const { operation } = payload(m, 'FactRequest');
      if (!t.views.has(operation)) deny(404, 'metadata');
      const receipt = await api.latest(operation);
      const state = await snapshot(api, auth);
      const checkedAt = auth.fence(t, state);
      if (t.epoch !== epoch || res.destroyed || performance.now() >= deadline) deny(409, 'epoch');
      if (
        !state.history ||
        !state.workingCopies ||
        !t.views.has(operation) ||
        (name === 'findings'
          ? receipt.action !== 'finding list'
          : name === 'channels'
            ? receipt.action !== 'app logs'
            : name === 'facts'
              ? receipt.action !== 'facts' && receipt.action !== 'db query'
              : receipt.action !== 'checkpoint compare') ||
        receipt.state !== 'complete' ||
        receipt.receipt?.id !== operation
      )
        deny(404, 'metadata');
      if (name === 'findings') {
        const page = api.takeHistory(gate, operation);
        const selected = t.copies?.get(page.handle);
        if (
          !selected ||
          selected.revision !== page.revision ||
          selected.generation !== page.generation
        )
          deny(404, 'metadata');
        return send(res, 'RunHistory', {
          ...page,
          operation,
          scope: t.target,
          epoch,
          project: state.project,
          source: 'paired',
          checkedAt,
        });
      }
      if (name === 'channels')
        return send(res, 'ServiceEvents', {
          ...api.takeEvents(gate, operation),
          operation,
          scope: t.target,
          epoch,
          project: state.project,
          source: 'paired',
          checkedAt,
        });
      if (name === 'comparison')
        return send(res, 'ComparisonResult', {
          ...api.takeComparison(gate, operation),
          operation,
          scope: t.target,
          project: state.project,
          epoch,
          source: 'paired',
          checkedAt,
        });
      const data =
        receipt.action === 'db query'
          ? api.takePage(gate, operation)
          : api.takeFacts(gate, operation);
      if ('handle' in data) {
        const copy = t.copies?.get(data.handle);
        if (!copy || copy.generation !== data.generation || copy.revision !== data.revision)
          deny(404, 'metadata');
      }
      return send(res, 'QueryResult', {
        ...data,
        operation,
        scope: t.target,
        project: state.project,
        epoch,
        source: 'paired',
        checkedAt,
      });
    }
    if (name === 'checkpoints') {
      const result = await api.checkpoints(
        gate,
        t.revision,
        () => !res.destroyed && performance.now() < deadline,
      );
      const state = await snapshot(api, auth);
      if (t.epoch !== epoch || res.destroyed || performance.now() >= deadline) deny(409, 'epoch');
      if (!state.history || !state.workingCopies) deny(404, 'metadata');
      const checkedAt = auth.fence(t, state);
      const next = new Map<string, string>();
      const items = result.items.map(({ id: internal, ...fields }) => {
        const handle =
          [...(t.checkpoints ?? [])].find(([, saved]) => internal === saved)?.[0] ?? randomUUID();
        next.set(handle, internal);
        return { ...fields, handle };
      });
      t.checkpoints = next;
      return send(res, 'Checkpoints', {
        compareRows: result.compareRows,
        source: 'paired',
        scope: t.target,
        epoch,
        project: state.project,
        checkedAt,
        items,
        more: result.more,
      });
    }
    if (name === 'environments') {
      const result = await api.environments(
        gate,
        t.revision,
        () => !res.destroyed && performance.now() < deadline,
      );
      const state = await snapshot(api, auth);
      if (t.epoch !== epoch || res.destroyed || performance.now() >= deadline) deny(409, 'epoch');
      if (!state.history || !state.workingCopies) deny(404, 'metadata');
      const checkedAt = auth.fence(t, state);
      const next: NonNullable<typeof t.copies> = new Map();
      const builds: NonNullable<typeof t.builds> = new Map();
      const items = result.items.map(({ copy, prepared, ...fields }) => {
        const { generation, revision } = fields;
        const old = [...(t.copies ?? [])].find(
          ([, c]) => c.copy === copy && c.generation === generation && c.revision === revision,
        );
        const handle = old?.[0] ?? randomUUID();
        next.set(handle, { copy, generation, revision });
        let build: string | null = null;
        if (prepared) {
          build =
            [...(t.builds ?? [])].find(
              ([, v]) => v.copyHandle === handle && v.build === prepared,
            )?.[0] ?? randomUUID();
          builds.set(build, { copyHandle: handle, build: prepared });
        }
        return { ...fields, handle, prepared: build };
      });
      t.copies = next;
      t.builds = builds;
      return send(res, 'Environments', {
        attempt: attemptHandles((t.attempts ??= new Map<string, string>()))(result.capture),
        checkpoints: result.checkpoints,
        source: 'paired',
        scope: t.target,
        epoch,
        project: state.project,
        checkedAt,
        items,
        more: result.more,
      });
    }
    if (name === 'saved') {
      const saved = await api.saved(
        gate,
        t.revision,
        () => !res.destroyed && performance.now() < deadline,
      );
      const state = await snapshot(api, auth);
      if (t.epoch !== epoch || res.destroyed || performance.now() >= deadline) deny(409, 'epoch');
      return send(res, 'Saved', {
        ...saved,
        checkedAt: auth.fence(t, state),
        scope: t.target,
        epoch,
        source: 'paired',
        project: state.project,
      });
    }
    if (name === 'search') {
      const query = payload(m, 'InvestigationSearch');
      const page = await api.search(
        gate,
        epoch,
        t.revision,
        query,
        () => !res.destroyed && performance.now() < deadline,
      );
      const state = await snapshot(api, auth);
      if (t.epoch !== epoch || res.destroyed || performance.now() >= deadline) deny(409, 'epoch');
      const checkedAt = auth.fence(t, state);
      const handles = (t.attempts ??= new Map<string, string>());
      const handleFor = attemptHandles(handles);
      const items = page.items.map((row) => {
        const attempt = handleFor(row.id);
        return {
          attempt,
          pairedCapture: api.pairedCapture(row.id),
          saved: row.saved,
          relationship: row.relationship,
          related: row.related
            ? {
                attempt: handleFor(row.related.id),
                status: row.related.status,
                retry: row.related.retry,
              }
            : null,
          created: Date.parse(row.created),
          reviewAt: row.reviewAt,
          repository: row.repository,
          branch: row.branch,
          revision: row.revision,
          pullRequest: row.pullRequest,
          run: row.run,
          test: row.test,
          status: row.status,
          completeness: row.completeness,
          availability: row.availability,
          retry: row.retry,
          pinned: row.pinned,
          trust: row.trust,
        };
      });
      return send(res, 'Investigations', {
        scope: t.target,
        epoch,
        checkedAt,
        source: 'paired',
        project: state.project,
        observedAt: page.observedAt,
        items,
        next: page.next,
      });
    }
    if (name === 'preferences' || name === 'validate' || name === 'save') {
      const bound = {
        ...gate,
        valid: () => gate.valid() && !res.destroyed && performance.now() < deadline,
      };
      if (name === 'save') {
        const { validation, ...draft } = payload(m, 'Save');
        const preview = t.preview;
        delete t.preview;
        if (
          !preview ||
          preview.id !== validation ||
          preview.until <= auth.active(t) ||
          preview.draft !== JSON.stringify(draft)
        )
          deny(409, 'preview');
        const saved = await api.preferences(
          { ...bound, valid: previewValid(bound.valid, preview.until, () => auth.active(t)) },
          t.revision,
          draft,
        );
        await fence();
        auth.touch(t);
        return send(res, 'Preferences', saved);
      }
      const prior = await api.preferences(bound, t.revision);
      const now = await fence();
      if (name === 'preferences') return send(res, 'Preferences', prior);
      const draft = payload(m, 'Draft');
      if (draft.revision !== prior.revision) deny(409, 'changed');
      const changed = (Object.keys(prior.values) as (keyof typeof prior.values)[]).filter(
        (k) => prior.values[k] !== draft.values[k],
      );
      const validation = token();
      t.preview = { id: validation, draft: JSON.stringify(draft), until: now + 60000 };
      return send(res, 'Diff', { ...draft, validation, changed });
    }
    if (name === 'preview' || name === 'cancel') {
      const intent =
        name === 'preview'
          ? payload(m, 'Intent')
          : { ...payload(m, 'Cancellation'), action: 'cancel' as const };
      if (intent.epoch !== t.epoch || intent.target !== t.target) deny(409, 'target');
      if (intent.action === 'pin' && 'attempt' in intent) {
        if (typeof intent.attempt !== 'string') deny(404, 'metadata');
        const capture = t.attempts?.get(intent.attempt);
        if (!capture || !api.pairedCapture(capture)) deny(404, 'metadata');
      }
      if (intent.action === 'exchange export') {
        const capture = t.attempts?.get(intent.attempt);
        if (!capture || !api.pairedCapture(capture) || api.exportMode(capture) !== intent.mode)
          deny(404, 'metadata');
      }
      if (intent.action === 'restore-full' || intent.action === 'restore-database') {
        const capture = t.attempts?.get(intent.attempt);
        if (!capture || !api.pairedCapture(capture) || !api.canRestore(capture))
          deny(404, 'metadata');
      }
      const selected =
        'handle' in intent && typeof intent.handle === 'string'
          ? t.copies?.get(intent.handle)
          : undefined;
      if (
        'handle' in intent &&
        (!selected ||
          selected.revision !== intent.revision ||
          selected.generation !== intent.generation)
      )
        deny(404, 'metadata');
      const build = intent.action === 'app replace' ? t.builds?.get(intent.build) : undefined;
      if (intent.action === 'app replace' && (!build || build.copyHandle !== intent.handle))
        deny(404, 'metadata');
      const saved =
        'checkpoint' in intent && intent.checkpoint !== null
          ? t.checkpoints?.get(intent.checkpoint)
          : undefined;
      if ('checkpoint' in intent && intent.checkpoint !== null && !saved) deny(404, 'metadata');
      const peer =
        intent.action === 'checkpoint compare' ? t.checkpoints?.get(intent.other) : undefined;
      if (intent.action === 'checkpoint compare' && (!saved || !peer || peer === saved))
        deny(404, 'metadata');
      const checkpoint =
        saved && peer
          ? {
              id: saved,
              other: peer,
              ...(intent.action === 'checkpoint compare' && intent.selection
                ? { selection: intent.selection }
                : {}),
            }
          : intent.action === 'env duplicate'
            ? {}
            : intent.action === 'checkpoint create'
              ? { label: intent.label }
              : intent.action === 'env reset'
                ? { loss: intent.loss, ...(saved ? { id: saved } : {}) }
                : saved
                  ? { id: saved }
                  : undefined;
      let change = intent.action === 'organize' ? intent.change : undefined;
      if (change && 'attempt' in change) {
        const capture = t.attempts?.get(change.attempt);
        if (!capture) deny(404, 'metadata');
        change = { ...change, attempt: capture };
      }
      const preview = await api.preview(
        gate,
        intent.action,
        intent.action === 'cancel' ? id : intent.action === 'reconcile' ? intent.operation : null,
        'sequence' in intent ? intent.sequence : 0,
        change,
        selected,
        checkpoint,
        build?.build,
        intent.action === 'db query'
          ? { handle: intent.handle, query: intent.query, pageFrom: intent.pageFrom }
          : undefined,
        intent.action === 'db edit' ? intent.edit : undefined,
        intent.action === 'rerun' ||
          intent.action === 'finding list' ||
          intent.action === 'finding record'
          ? intent
          : undefined,
      );
      await fence();
      auth.touch(t);
      return send(res, 'Plan', preview);
    }
    if (name === 'decision') return send(res, 'Plan', api.decision(gate, id));
    if (name === 'submit') {
      const { status, fresh } = await api.submit(gate, payload(m, 'Submit'));
      await fence();
      if (fresh) auth.touch(t);
      return send(res, 'Status', status, 202);
    }
    if (name === 'list') {
      const { items, snapshot } = await api.list();
      const now = await fence();
      const offset = position(t, m.cursor, 'list', snapshot, now);
      const next =
        offset + 50 < items.length ? remember(t, 'list', snapshot, offset + 50, now) : null;
      return send(res, 'Page', { items: items.slice(offset, offset + 50), next });
    }
    if (name === 'status') {
      const status = await api.latest(id);
      await fence();
      return send(res, 'Status', status);
    }
    if (name === 'watch') return await stream(res, api, auth, t, id, m.cursor);
    const unreachable: never = name;
    return deny(405, unreachable);
  } catch (error) {
    if (error instanceof Error && 'status' in error && error.status === 401) auth.revoke(t.id);
    throw error;
  } finally {
    t[quota]--;
  }
}
