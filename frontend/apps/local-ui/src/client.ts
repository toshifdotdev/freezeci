import createClient from 'openapi-fetch';
import { validPage } from './query.ts';
import type { paths } from '@freezeci/contracts/protocol';
import {
  descriptor,
  type Wire,
  parse,
  responseLimit,
  encode,
  negotiate,
  instruction,
  reasons,
  transcript,
} from '@freezeci/contracts/descriptor';

export class Refused extends Error {
  readonly status: number;
  constructor(status: number) {
    super('Request refused');
    this.status = status;
  }
}
function check(ok: unknown): asserts ok {
  if (!ok) throw new Refused(0);
}
function hex(value: ArrayBuffer) {
  return Array.from(new Uint8Array(value), (v) => v.toString(16).padStart(2, '0')).join('');
}
async function read<K extends keyof Wire>(res: Response, key: K) {
  const size = Number(res.headers.get('content-length'));
  const limit = responseLimit(key);
  check(
    res.headers.get('content-type') === 'application/json' &&
      Number.isSafeInteger(size) &&
      size > 0 &&
      size <= limit &&
      res.body,
  );
  const reader = res.body.getReader();
  const data = new Uint8Array(size);
  let n = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      check(n + part.value.byteLength <= size);
      data.set(part.value, n);
      n += part.value.byteLength;
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  check(n === size);
  // A complete invalid document is a protocol failure. Do not confuse it
  // with a disrupted acknowledgement during the stream read above.
  try {
    if (key !== 'Version') return parse(key, data, limit);
    const version = negotiate(data);
    check(version);
    return version as Wire[K];
  } catch {
    throw new Refused(0);
  }
}
function validStatus(status: Wire['Status']) {
  const r = status.receipt;
  if (status.action === 'organize') check(['complete', 'denied', 'expired'].includes(status.state));
  check(
    (status.action.startsWith('db ') ||
      status.action === 'rerun' ||
      status.action.startsWith('finding ') ||
      status.action.startsWith('app ') ||
      status.action.startsWith('checkpoint ') ||
      status.action.startsWith('env ') ||
      ['pin', 'exchange export', 'organize', 'facts', 'restore-full', 'restore-database'].includes(
        status.action,
      )) ===
      (status.subject === null),
  );
  check(
    (!status.cancellable ||
      (status.state === 'queued' &&
        (status.action === 'pin' ||
          status.action === 'exchange export' ||
          status.action.startsWith('db ') ||
          status.action === 'rerun' ||
          status.action.startsWith('finding ') ||
          status.action.startsWith('app ') ||
          status.action.startsWith('checkpoint ') ||
          status.action.startsWith('env '))) ||
      ((status.state === 'queued' || (status.state === 'started' && status.sequence > 0)) &&
        (status.action === 'restore-full' || status.action === 'restore-database'))) &&
      (status.state !== 'queued' || status.cancellable || status.action === 'facts') &&
      (!status.recoverable || status.state === 'uncertain'),
  );
  if (['queued', 'started', 'uncertain'].includes(status.state)) check(!r);
  else {
    const editResult =
      status.state === 'reconciled-committed' || status.state === 'reconciled-rolled-back';
    const exportResult =
      status.state === 'reconciled-published' || status.state === 'reconciled-aborted';
    const resolved =
      exportResult ||
      editResult ||
      status.state === 'reconciled-retained' ||
      status.state === 'reconciled-removed';
    check(
      r &&
        status.sequence > 0 &&
        (resolved
          ? r.id !== status.operation &&
            (exportResult
              ? status.action === 'exchange export'
              : editResult
                ? status.action === 'db edit' || status.action === 'db reconcile'
                : status.action.startsWith('env ') ||
                  status.action === 'restore-full' ||
                  status.action === 'restore-database')
          : r.id === status.operation),
    );
    if (status.state === 'complete' || resolved)
      check(
        r.result === 'complete' &&
          r.reason === 'none' &&
          (r.exit === 0 || status.action === 'rerun'),
      );
    else if (status.state === 'cancelled' || status.state === 'abandoned')
      check(r.result === 'cancelled' && r.reason === 'cancelled' && r.exit === 130);
    else if (status.state === 'denied' || status.state === 'expired')
      check(
        r.result === 'failed' &&
          r.reason === status.state &&
          r.exit === (status.state === 'denied' ? 3 : 6),
      );
    else
      check(
        r.result === 'failed' && ['conflict', 'unavailable'].includes(r.reason) && r.exit !== 0,
      );
  }
  return status;
}
export function trusted() {
  return (
    window.top === window &&
    window.isSecureContext &&
    document.visibilityState === 'visible' &&
    location.protocol === 'http:' &&
    location.hostname === '127.0.0.1' &&
    !!location.port &&
    [
      '/',
      '/projects/',
      '/start/',
      '/overview/',
      '/investigations/',
      '/investigation/',
      '/evidence/',
      '/restore/',
      '/environments/',
      '/workbench/',
      '/database/',
      '/diagnostics/',
      '/settings/',
      '/storage/',
      '/runner/',
      '/logs/',
    ].some((path) => location.href === location.origin + path) &&
    !location.search &&
    !navigator.serviceWorker?.controller
  );
}
export function channel(signal: AbortSignal) {
  const inflight = new AbortController();
  const { build } = descriptor;
  const origin = location.origin;
  let challenge = '',
    secret: CryptoKey | undefined,
    session = '',
    bearer = '',
    nonces: string[] = [],
    epoch = '';
  let lease = 0,
    issued = 0;
  let used = new Set<string>();
  const ensure = () => {
    signal.throwIfAborted();
    check(trusted() && origin === location.origin);
    if (session && performance.now() >= lease) throw new Refused(401);
  };
  function erase() {
    secret = undefined;
    session = bearer = epoch = challenge = '';
    nonces = [];
    used.clear();
  }
  signal.addEventListener('abort', erase, { once: true });
  const api = createClient<paths>({
    baseUrl: origin,
    async fetch(req) {
      ensure();
      const url = new URL(req.url);
      check(
        url.origin === origin && url.pathname.startsWith('/local/v1/') && !url.search && !url.hash,
      );
      const path = url.pathname,
        method = req.method;
      const headers = req.headers;
      const request = headers.get('X-Freezeci-Request')!;
      const nonce = headers.get('X-Freezeci-Nonce') ?? '';
      const cursor = headers.get('X-Freezeci-Cursor') ?? '';
      const views = headers.get('X-Freezeci-Views') ?? '';
      if (path !== '/local/v1/version') {
        check(secret && challenge);
        const body = hex(await crypto.subtle.digest('SHA-256', await req.clone().arrayBuffer()));
        const text = transcript({
          origin,
          path,
          method,
          request,
          nonce,
          cursor,
          views,
          scope: headers.get('X-Freezeci-Scope') ?? '',
          session,
          challenge,
          body,
          contract: build.contract,
          revision: build.revision,
        });
        const signature = await crypto.subtle.sign(
          'Ed25519',
          secret,
          new TextEncoder().encode(text),
        );
        ensure();
        headers.set('X-Freezeci-Proof', hex(signature));
        if (session) headers.set('Authorization', 'Bearer ' + bearer);
      }
      const response = await fetch(req, {
        cache: 'no-store',
        mode: 'same-origin',
        credentials: 'omit',
        redirect: 'error',
        referrer: '',
        referrerPolicy: 'same-origin',
        signal: req.signal,
      });
      ensure();
      check(
        !response.redirected &&
          response.url === req.url &&
          response.headers.get('cache-control') === 'no-store' &&
          request === response.headers.get('x-request-id'),
      );
      if (!response.ok) {
        check(Object.hasOwn(reasons, response.status));
        // An error status is already known. A broken problem body must never
        // convert a refusal into an unacknowledged successful submission.
        const issue = await read(response, 'ResponseProblem').catch(() => {
          throw new Refused(0);
        });
        const rule = instruction(response.status as keyof typeof reasons, method === 'GET');
        check(
          issue.reason === rule.reason &&
            issue.retryable === rule.retryable &&
            issue.next === rule.next &&
            issue.requestId === response.headers.get('x-request-id'),
        );
        throw new Refused(response.status);
      }
      return response;
    },
  });
  function request(
    write = false,
    extra: Record<string, string> = {},
    stop?: AbortSignal,
    closing = false,
    reqTimeout = true,
  ) {
    if (!closing) inflight.signal.throwIfAborted();
    ensure();
    let nonce = '';
    if (write) {
      if (!closing && nonces.length < 2) throw new Refused(429);
      nonce = nonces.shift() ?? '';
      check(nonce && !used.has(nonce));
      used.add(nonce);
    }
    // The generated header contract is required even before the byte-level
    // signer replaces the placeholder. A request is constructed only once.
    const header = {
      'X-Freezeci-Contract': build.contract,
      'X-Freezeci-Revision': build.revision,
      'X-Freezeci-Request': crypto.randomUUID(),
      'X-Freezeci-Proof': '',
      'X-Freezeci-Nonce': nonce,
      ...extra,
    };
    return {
      params: { header },
      parseAs: 'stream' as const,
      signal: AbortSignal.any([
        signal,
        ...(closing ? [] : [inflight.signal]),
        ...(stop ? [stop] : []),
        ...(reqTimeout ? [AbortSignal.timeout(4000)] : []),
      ]),
    };
  }
  function scoped(scope: string, write = false, stop?: AbortSignal) {
    check(/^[0-9a-f]{64}$/.test(scope));
    const req = request(write, {}, stop);
    return { ...req, params: { header: { ...req.params.header, 'X-Freezeci-Scope': scope } } };
  }
  function metadata(scope: string, id: string, stop?: AbortSignal) {
    check(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id));
    const req = scoped(scope, false, stop);
    return { ...req, params: { ...req.params, path: { id } } };
  }
  function at(id: string, write = false, extra: Record<string, string> = {}, stop?: AbortSignal) {
    const r = request(write, extra, stop, false, !('X-Freezeci-Cursor' in extra));
    return { ...r, params: { ...r.params, path: { id } } };
  }
  async function take<K extends keyof Wire>(
    reply: Promise<{ response: Response }>,
    key: K,
    status = 200,
  ) {
    const startEpoch = epoch;
    const { response } = await reply;
    check(response.status === status);
    const value = await read(response, key);
    ensure();
    if (epoch !== startEpoch) throw new Refused(409);
    return value;
  }
  function setLease(value: Wire['Session'] | Wire['Capabilities'], start: number) {
    check(
      value.expires > value.now &&
        value.idleUntil > value.now &&
        value.idleUntil <= value.expires &&
        new Set(value.nonces).size === value.nonces.length,
    );
    if (epoch !== value.epoch) used = new Set();
    else used = new Set(value.nonces.filter((v) => used.has(v)));
    epoch = value.epoch;
    nonces = value.nonces.filter((v) => !used.has(v));
    lease = start + Math.min(value.leaseMs, value.expires - value.now, value.idleUntil - value.now);
    ensure();
  }
  return {
    ensure,
    deadline: () => lease,
    canSubmit: () => nonces.length >= 2,
    epoch: () => epoch,
    async pair(code: string) {
      check(!secret && !session && /^[0-9a-f]{32}$/.test(code));
      const v = await take(api.GET('/local/v1/version', request()), 'Version');
      challenge = v.challenge;
      const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, false, [
        'sign',
        'verify',
      ])) as CryptoKeyPair;
      const publicKey = hex(await crypto.subtle.exportKey('raw', pair.publicKey));
      ensure();
      secret = pair.privateKey;
      const start = performance.now();
      const exchanged = await take(
        api.POST('/local/v1/session/exchange', {
          ...request(),
          body: { code, build, publicKey, challenge },
        }),
        'Session',
      );
      bearer = exchanged.bearer;
      session = exchanged.session;
      setLease(exchanged, start);
    },
    async renew(views: string[]) {
      const start = performance.now();
      check(start >= issued);
      issued = start;
      const current = await take(
        api.GET('/local/v1/capabilities', request(false, { 'X-Freezeci-Views': views.join(',') })),
        'Capabilities',
      );
      check(
        start === issued &&
          JSON.stringify(views) === JSON.stringify(current.views) &&
          (current.reason === 'setup') ===
            (current.project === 'start' || current.project === 'workspace') &&
          (current.reason !== 'setup' || !current.history) &&
          (!current.workingCopies || current.history) &&
          current.canPin === (current.reason === 'ready'),
      );
      setLease(current, start);
      return current;
    },
    async close() {
      inflight.abort();
      const { response } = await api.DELETE(
        '/local/v1/session',
        request(true, {}, undefined, true),
      );
      check(response.status === 204);
      erase();
    },
    async configuration(scope: string, draft: Wire['Configuration'], stop: AbortSignal) {
      const value = await take(
        api.POST('/local/v1/configuration/preview', { ...scoped(scope, true, stop), body: draft }),
        'ConfigurationReview',
      );
      check(
        value.scope === scope &&
          value.epoch === epoch &&
          Object.entries(draft).every(([k, v]) => value[k as keyof typeof draft] === v),
      );
      return value;
    },
    async discover(
      scope: string,
      request: Wire['Discovery'] | { handle: string },
      stop?: AbortSignal,
    ) {
      const result = await ('source' in request
        ? take(
            api.POST('/local/v1/projects/discovery', {
              ...scoped(scope, true, stop),
              body: request,
            }),
            'Candidate',
          )
        : take(
            api.GET('/local/v1/projects/{id}/config', metadata(scope, request.handle, stop)),
            'Candidate',
          ));
      check(
        result.scope === scope &&
          result.epoch === epoch &&
          ('source' in request
            ? request.source === result.source
            : request.handle === result.handle),
      );
      return result;
    },
    async projects(scope: string, stop?: AbortSignal) {
      const result = await take(
        api.GET('/local/v1/projects', scoped(scope, false, stop)),
        'Projects',
      );
      check(result.scope === scope && result.epoch === epoch);
      return result;
    },
    async diagnostics(scope: string, stop: AbortSignal) {
      const result = await take(
        api.GET('/local/v1/diagnostics', scoped(scope, false, stop)),
        'Diagnostics',
      );
      check(result.scope === scope && result.epoch === epoch);
      return result;
    },
    async report(scope: string, body: Wire['DiagnosticSelection'], stop: AbortSignal) {
      const result = await take(
        api.POST('/local/v1/diagnostics/preview', { ...scoped(scope, true, stop), body }),
        'DiagnosticReport',
      );
      const f = result.fields;
      check(
        result.scope === scope &&
          result.epoch === epoch &&
          !!f.health === body.health &&
          !!f.operations === body.operations &&
          (body.resources || f.availableMiB === null) &&
          (body.copies || f.copiesNeedingAttention === null),
      );
      return result;
    },
    async storage(scope: string, stop: AbortSignal) {
      const result = await take(
        api.GET('/local/v1/storage', scoped(scope, false, stop)),
        'Storage',
      );
      check(
        result.scope === scope &&
          result.epoch === epoch &&
          result.capacity > 0 &&
          result.warningPercent < result.criticalPercent &&
          result.criticalPercent <= 100 &&
          result.logical === result.uniquePayload + result.deduplicationSavings &&
          result.physical >=
            result.images +
              result.databases +
              result.checkpoints +
              result.staged +
              result.pendingDeletion +
              result.quarantined &&
          result.available ===
            Math.max(
              0,
              Math.min(
                result.diskFree - result.minimumFree - result.recoveryHeadroom,
                result.capacity - result.physical,
              ) - result.reserved,
            ),
      );
      return result;
    },
    async dependencies(scope: string, stop: AbortSignal) {
      const data = await take(
        api.POST('/local/v1/storage/dependencies', {
          ...scoped(scope, true, stop),
          body: { target: scope, epoch },
        }),
        'Dependencies',
      );
      check(
        data.scope === scope &&
          data.epoch === epoch &&
          data.modified <= data.active &&
          (data.eligible
            ? data.reviewAt <= data.checkedAt &&
              !data.pinned &&
              !data.pending &&
              !data.active &&
              !data.checkpoints &&
              data.integrity === 'observed' &&
              data.parts.every((p) => p.present) &&
              data.estimate === data.parts.reduce((n, p) => n + (p.shared ? 0 : p.bytes), 0)
            : data.estimate === 0),
      );
      return data;
    },
    async findings(scope: string, operation: string, stop: AbortSignal) {
      const page = await take(
        api.POST('/local/v1/findings/read', { ...scoped(scope, true, stop), body: { operation } }),
        'RunHistory',
      );
      check(
        page.scope === scope &&
          page.epoch === epoch &&
          page.operation === operation &&
          (!page.more || page.runs.length === 20) &&
          (page.contrast === null || page.runs.length >= 4) &&
          page.runs.every(
            (run, index) =>
              [run.seed, run.profile, run.source, run.build].every((key) => key <= index + 1) &&
              (run.classification !== 'passed' ||
                (run.status === 'passed' && run.exit.kind === 'exit' && run.exit.code === 0)),
          ) &&
          page.findings.every(
            (f) =>
              f.run <= page.runs.length &&
              f.run !== f.other &&
              ((f.review !== 'supported' && f.review !== 'contradicted') ||
                (f.other === f.run + 3 && f.hypothesis === 'seed-sensitive')) &&
              (f.other === null || f.other <= page.runs.length),
          ),
      );
      return page;
    },
    async channels(scope: string, operation: string, stop: AbortSignal) {
      const data = await take(
        api.POST('/local/v1/channels/read', { ...scoped(scope, true, stop), body: { operation } }),
        'ServiceEvents',
      );
      check(data.scope === scope && data.epoch === epoch && data.operation === operation);
      return data;
    },
    async comparison(scope: string, operation: string, stop: AbortSignal) {
      const result = await take(
        api.POST('/local/v1/comparisons', { ...scoped(scope, true, stop), body: { operation } }),
        'ComparisonResult',
      );
      const expected =
        result.project === 'checkout'
          ? 'orders,payments,deliveries'
          : result.project === 'reservation'
            ? 'inventory,reservations,adjustments'
            : '';
      check(
        result.scope === scope &&
          result.epoch === epoch &&
          result.operation === operation &&
          result.tables.map((t) => t.table).join(',') === expected &&
          result.tables.every(
            (t) => t.left + t.added === t.right + t.removed && t.removed + t.modified <= t.left,
          ),
      );
      if (result.detail) {
        const page = result.detail,
          summary = result.tables.find((t) => t.table === page.table);
        check(
          summary &&
            page.total ===
              (page.changesOnly
                ? summary.modified + summary.added + summary.removed
                : summary.left + summary.added) &&
            page.records.length === Math.min(20, page.total - 20 * (page.page - 1)) &&
            new Set(page.records.map((r) => r.join)).size === page.records.length &&
            new Set(page.fields).size === page.fields.length &&
            page.records.every(
              (r) =>
                (r.before || r.after) &&
                (!r.before || r.before.length === page.fields.length) &&
                (!r.after || r.after.length === page.fields.length) &&
                (!page.changesOnly || JSON.stringify(r.before) !== JSON.stringify(r.after)),
            ),
        );
      }
      return result;
    },
    async facts(scope: string, operation: string, stop: AbortSignal) {
      const result = await take(
        api.POST('/local/v1/queries', { ...scoped(scope, true, stop), body: { operation } }),
        'QueryResult',
      );
      check(
        result.scope === scope &&
          result.epoch === epoch &&
          result.operation === operation &&
          ('row' in result
            ? (result.project === 'checkout' && result.row.table === 'orders') ||
              (result.project === 'reservation' && result.row.table === 'inventory')
            : validPage(result)),
      );
      return result;
    },
    async checkpoints(scope: string, stop?: AbortSignal) {
      const data = await take(
        api.GET('/local/v1/checkpoints', scoped(scope, false, stop)),
        'Checkpoints',
      );
      check(
        data.scope === scope &&
          data.epoch === epoch &&
          (!data.more || data.items.length === 20) &&
          new Set(data.items.map((row) => row.handle)).size === data.items.length &&
          data.items.every(
            (row, index) =>
              row.number === index + 1 &&
              (row.parent === null
                ? !row.ancestor || data.more
                : row.ancestor &&
                  row.parent !== row.number &&
                  data.items[row.parent - 1]?.mode === row.mode),
          ),
      );
      return data;
    },
    async environments(scope: string, stop?: AbortSignal) {
      const data = await take(
        api.GET('/local/v1/environments', scoped(scope, false, stop)),
        'Environments',
      );
      check(
        data.scope === scope &&
          data.epoch === epoch &&
          (!data.more || data.items.length === 20) &&
          new Set(data.items.map((item) => item.handle)).size === data.items.length &&
          data.items.every(
            (item, i) =>
              item.number === i + 1 &&
              (!item.editDatabase || item.reviewDatabase) &&
              (!item.reviewLogs || item.reviewApplication) &&
              (!item.lastEdit || (item.editDatabase && item.lastEdit.revision <= item.revision)) &&
              (item.prepared === null || (item.reviewApplication && item.mode === 'full')) &&
              new Set(item.controls).size === item.controls.length &&
              (!item.controls.includes('env remove') || item.phase === 'stopped') &&
              (!item.controls.includes('env resume') || item.phase === 'stopped') &&
              (!item.controls.includes('env idle-stop') ||
                (item.phase === 'running' && item.idleMinutes > 0)) &&
              (!item.verified ||
                (item.verifiedAt !== null &&
                  item.phase === 'running' &&
                  !item.modified &&
                  item.recovery === 'none')),
          ),
      );
      return data;
    },
    async saved(scope: string, stop?: AbortSignal) {
      const data = await take(
        api.GET('/local/v1/investigations/saved', scoped(scope, false, stop)),
        'Saved',
      );
      check(
        data.scope === scope &&
          data.epoch === epoch &&
          [data.collections, data.views].every(
            (items) => new Set(items.map((item) => item.name)).size === items.length,
          ),
      );
      return data;
    },
    async search(scope: string, filter: Wire['InvestigationSearch'], stop?: AbortSignal) {
      const body = parse(
        'InvestigationSearch',
        encode('InvestigationSearch', filter, 16384),
        16384,
      );
      const result = await take(
        api.POST('/local/v1/investigations/search', { ...scoped(scope, true, stop), body }),
        'Investigations',
      );
      check(
        result.scope === scope &&
          result.epoch === epoch &&
          result.items.length <= body.limit &&
          new Set(result.items.map((row) => row.attempt)).size === result.items.length,
      );
      return result;
    },
    async investigation(scope: string, id: string, stop?: AbortSignal) {
      const request = metadata(scope, id, stop);
      const result = await take(api.GET('/local/v1/investigations/{id}', request), 'Investigation');
      check(
        result.attempt === id &&
          result.epoch === epoch &&
          result.scope === scope &&
          result.finalized >= result.created,
      );
      return result;
    },
    async components(scope: string, id: string, stop?: AbortSignal) {
      const request = metadata(scope, id, stop);
      const result = await take(
        api.GET('/local/v1/captures/{id}/components', request),
        'Components',
      );
      check(
        result.attempt === id &&
          result.epoch === epoch &&
          result.scope === scope &&
          new Set(result.items.map((item) => item.component)).size === result.items.length,
      );
      return result;
    },
    async component(scope: string, id: string, stop?: AbortSignal) {
      const request = metadata(scope, id, stop);
      const result = await take(api.GET('/local/v1/components/{id}', request), 'Component');
      check(result.component === id && result.epoch === epoch && result.scope === scope);
      return result;
    },
    async overview(scope: string, stop?: AbortSignal) {
      const result = await take(
        api.GET('/local/v1/overview', scoped(scope, false, stop)),
        'Overview',
      );
      check(
        result.scope === scope &&
          result.epoch === epoch &&
          result.disk.checkedAt === result.checkedAt &&
          (!result.copies ||
            (result.copies.checkedAt === result.checkedAt &&
              result.copies.lastRunning + result.copies.attention <= result.copies.retained)) &&
          (result.disk.status === 'unknown' && result.disk.reason === 'not-inspected') ===
            (result.copies === null),
      );
      return result;
    },
    preferences(scope: string, stop?: AbortSignal) {
      return take(api.GET('/local/v1/preferences', scoped(scope, false, stop)), 'Preferences');
    },
    async validate(scope: string, draft: Wire['Draft'], stop?: AbortSignal) {
      const body = parse('Draft', encode('Draft', draft, 8192), 8192);
      const result = await take(
        api.POST('/local/v1/preferences/validate', { ...scoped(scope, true, stop), body }),
        'Diff',
      );
      check(
        result.revision === body.revision &&
          Object.entries(body.values).every(
            ([k, v]) => result.values[k as keyof typeof body.values] === v,
          ),
      );
      return result;
    },
    async save(scope: string, draft: Wire['Save'], stop?: AbortSignal) {
      const body = parse('Save', encode('Save', draft, 8192), 8192);
      const result = await take(
        api.PUT('/local/v1/preferences/presentation', { ...scoped(scope, true, stop), body }),
        'Preferences',
      );
      check(
        result.source === 'saved' &&
          result.revision !== body.revision &&
          Object.entries(body.values).every(
            ([k, v]) => result.values[k as keyof typeof body.values] === v,
          ),
      );
      return result;
    },
    async preview(body: Wire['Intent']) {
      const plan = await take(api.POST('/local/v1/plans', { ...request(true), body }), 'Plan');
      check(
        plan.action === body.action &&
          plan.subject === (body.action === 'reconcile' ? body.operation : null),
      );
      return plan;
    },
    async cancel(id: string, body: Wire['Cancellation']) {
      const plan = await take(
        api.POST('/local/v1/operations/{id}/cancel', { ...at(id, true), body }),
        'Plan',
      );
      check(plan.action === 'cancel' && plan.subject === id);
      return plan;
    },
    async decision(plan: Wire['Plan']) {
      const next = await take(api.GET('/local/v1/plans/{id}', at(plan.plan)), 'Plan');
      for (const k of Object.keys(plan) as (keyof typeof plan)[])
        if (
          k === 'expires' &&
          plan.action === 'db edit' &&
          plan.decision === 'waiting' &&
          next.decision !== 'waiting'
        )
          check(next.expires <= plan.expires);
        else if (k !== 'decision') check(next[k] === plan[k]);
      return next;
    },
    async submit(plan: Wire['Plan']) {
      const { operation, submission, reference } = plan;
      check(plan.decision === 'approved');
      const reply = await take(
        api.POST('/local/v1/operations', {
          ...request(true),
          body: { plan: plan.plan, operation, submission, reference },
        }),
        'Status',
        202,
      );
      check(
        reply.operation === operation &&
          reply.action === plan.action &&
          reply.subject === plan.subject,
      );
      return validStatus(reply);
    },
    async status(id: string, stop?: AbortSignal) {
      const result = await take(
        api.GET('/local/v1/operations/{id}', at(id, false, {}, stop)),
        'Status',
      );
      check(result.operation === id);
      return validStatus(result);
    },
    async list(cursor = '', stop?: AbortSignal) {
      const page = await take(
        api.GET('/local/v1/operations', request(false, { 'X-Freezeci-Cursor': cursor }, stop)),
        'Page',
      );
      page.items.forEach(validStatus);
      check(new Set(page.items.map((v) => v.operation)).size === page.items.length);
      return page;
    },
    async watch(id: string, cursor: string, stop: AbortSignal) {
      const { response } = await api.GET(
        '/local/v1/operations/{id}/events',
        at(id, false, { 'X-Freezeci-Cursor': cursor }, stop),
      );
      check(
        response.status === 200 &&
          response.headers.get('content-type') === 'text/event-stream' &&
          response.body,
      );
      ensure();
      return response.body;
    },
  };
}
export type Client = ReturnType<typeof channel>;
