import type { Wire } from '@freezeci/contracts/descriptor';
import { workspace, commands, destinations } from './foundation.ts';
import { channel, Refused } from './client.ts';
import { consume, Gap, jitter, reconnect } from './events.ts';

type Plan = Wire['Plan'];
type Status = Wire['Status'];
export type View = {
  unresolved: string | null;
  epoch: string;
  project: Wire['Capabilities']['project'];
  reason: Wire['Capabilities']['reason'];
  page: Wire['Page'];
  selected: Status | null;
  plan: Plan | null;
  message: string;
  working: boolean;
};
function pause(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, ms);
    function abort() {
      clearTimeout(timer);
      reject(new Gap());
    }
    signal.addEventListener('abort', abort, { once: true });
  });
}
// A malformed or uncorrelated response (status 0) cannot authorize
// continued display or a status fallback in the same tab.
const invalidSession = (err: unknown) =>
  err instanceof Refused && [0, 401, 403].includes(err.status);

export function session(
  update: (v: View) => void,
  reset: (message: string) => void,
  mask: () => void,
) {
  const life = new AbortController();
  const api = channel(life.signal);
  let scoped: ReturnType<typeof workspace> | undefined;
  let reconciling = false;
  let hints: BroadcastChannel | undefined;
  function release() {
    scoped?.dispose();
    scoped = undefined;
    hints?.close();
    hints = undefined;
  }
  function access() {
    if (!caps || !model || closing || life.signal.aborted) throw new Refused(401);
    if (offlineCheck) throw new Refused(503);
    try {
      api.ensure();
    } catch (e) {
      mask();
      end();
      throw e;
    }
    if (!scoped) {
      scoped = workspace(
        {
          client: api,
          clock: () => performance.now(),
          isSuspended: () => !!offlineCheck,
          pause,
          mask,
          uncertain: () => {
            reconciling = true;
          },
          lost: end,
          hint: () => hints?.postMessage('changed'),
        },
        caps,
      );
      if (typeof BroadcastChannel !== 'undefined') {
        try {
          hints = new BroadcastChannel('freezeci.presentation/1');
          hints.onmessage = (e) => scoped?.invalidate(e.data);
        } catch {
          /* Hints are optional. */
        }
      }
    }
    return scoped;
  }
  let caps: Wire['Capabilities'] | undefined;
  let deadline: ReturnType<typeof setTimeout>, refresh: ReturnType<typeof setTimeout>;
  let model: View | undefined;
  let closing = false;
  let pairing = false;
  let navigation = 0;
  let offlineCheck: { until: number } | undefined;
  let navigating = false,
    renewing = false;
  let observation = new AbortController();
  let reviewing = new AbortController();
  function stop() {
    release();
    life.abort();
    clearTimeout(deadline);
    clearTimeout(refresh);
    observation.abort();
    reviewing.abort();
    model = undefined;
    caps = undefined;
  }
  function end(message = 'Session closed. Pair again to check the latest records.') {
    if (life.signal.aborted) return;
    stop();
    reset(message);
  }
  function display(change: Partial<View>) {
    if (closing || life.signal.aborted || !model) return;
    try {
      api.ensure();
      model = { ...model, ...change, epoch: api.epoch() };
      if (!offlineCheck) update(model);
    } catch {
      end();
    }
  }
  function expire() {
    if (life.signal.aborted) return;
    const remaining = Math.min(api.deadline(), offlineCheck?.until ?? Infinity) - performance.now();
    if (remaining <= 0) return end();
    clearTimeout(deadline);
    deadline = setTimeout(expire, Math.ceil(remaining));
  }
  function fail(error: unknown) {
    if (closing) return;
    if (invalidSession(error) || !(error instanceof Refused) || error.status === 503) return end();
    display({
      working: false,
      plan: null,
      selected: null,
      page: { items: [], next: null },
      message:
        error.status === 429
          ? 'The local service is busy. Refresh activity before continuing.'
          : error.status === 422
            ? 'The library cannot admit this request. Check capacity in your terminal.'
            : 'The record changed or is unavailable. Refresh activity before continuing.',
    });
  }
  async function watch(id: string, original: AbortSignal) {
    const began = performance.now();
    const cap = AbortSignal.timeout(120000);
    const signal = AbortSignal.any([cap, original]);
    const exhausted = () => {
      if (!original.aborted)
        display({
          selected: null,
          page: { items: [], next: null },
          unresolved: id,
          message: 'Live updates stopped. Check the outcome to read the latest record.',
        });
    };
    cap.addEventListener('abort', exhausted, { once: true });
    try {
      let cursor = '',
        offset = 0,
        attempt = 0,
        interval = 2000;
      const max = 120000;
      while (!signal.aborted) {
        try {
          if (attempt <= reconnect.length) {
            const open = new AbortController();
            const combined = AbortSignal.any([open.signal, signal]);
            const timeout = setTimeout(() => open.abort(), 4000);
            try {
              const body = await api.watch(id, cursor, combined);
              clearTimeout(timeout);
              await consume(
                body,
                id,
                offset,
                (frame) => {
                  if (!signal.aborted) {
                    offset = frame.sequence;
                    cursor = frame.cursor;
                  }
                },
                combined,
              );
            } finally {
              clearTimeout(timeout);
              open.abort();
            }
          }
          signal.throwIfAborted();
          const status = await api.status(id, signal);
          signal.throwIfAborted();
          display({ selected: status });
          if (status.receipt || status.state === 'uncertain') {
            const page = await api.list('', signal);
            signal.throwIfAborted();
            display({
              page,
              message: status.receipt
                ? 'Checked against the local operation record.'
                : 'Outcome unconfirmed. Inspect the record before taking another action.',
            });
            return;
          }
        } catch (error) {
          if (signal.aborted) return;
          if (invalidSession(error)) return end();
          if (error instanceof Gap || error instanceof Refused) {
            cursor = '';
            offset = 0;
          }
          display({
            selected: null,
            page: { items: [], next: null },
            message: 'Live updates interrupted. Checking the operation record…',
          });
          try {
            const status = await api.status(id, signal);
            signal.throwIfAborted();
            display({ selected: status });
            if (status.receipt || status.state === 'uncertain') {
              const page = await api.list('', signal);
              signal.throwIfAborted();
              display({
                page,
                message: 'Live updates were interrupted. Showing the latest local record.',
              });
              return;
            }
          } catch (fault) {
            if (signal.aborted) return;
            if (invalidSession(fault)) return end();
          }
        }
        const next = reconnect[attempt++];
        const delay = next === undefined ? interval : jitter(next);
        if (next === undefined) interval = Math.min(10000, interval * 2);
        if (performance.now() - began + delay >= max) break;
        await pause(delay, signal);
      }
      if (!signal.aborted) exhausted();
    } catch (error) {
      if (!cap.aborted && !original.aborted) throw error;
    } finally {
      cap.removeEventListener('abort', exhausted);
    }
  }
  function observe(row: Status | null) {
    observation.abort();
    observation = new AbortController();
    if (!row || row.receipt || row.state === 'uncertain') return;
    const { signal } = observation;
    void watch(row.operation, signal).catch((error) => {
      if (!signal.aborted) fail(error);
    });
  }
  async function renew() {
    if (closing || life.signal.aborted || renewing) return;
    renewing = true;
    try {
      const sequence = navigation;
      const selected = model?.selected;
      const previous = caps;
      // Only a request started after the latest offline hint can restore the panel.
      const restoring = offlineCheck;
      const renewed = await api.renew(selected ? [selected.operation] : []);
      if (closing || life.signal.aborted || restoring !== offlineCheck) return;
      if (restoring && performance.now() >= restoring.until) return end();
      caps = renewed;
      offlineCheck = undefined;
      expire();
      if (scoped && !scoped.matches(caps)) {
        if (reconciling) return end('The session changed. Pair again to check Appearance.');
        release();
      }
      if (previous && previous.epoch !== caps.epoch) {
        mask();
        observation.abort();
        reviewing.abort();
        display({
          reason: caps.reason,
          page: { items: [], next: null },
          selected: null,
          plan: null,
          message: 'The library changed. Checking the latest records…',
        });
        const rotation = navigation;
        const page = await api.list();
        if (rotation !== navigation) return;
        const row = sequence === rotation && selected ? await api.status(selected.operation) : null;
        if (rotation !== navigation) return;
        display({
          reason: caps.reason,
          page,
          selected: row,
          message: 'Activity refreshed from the local library.',
        });
        observe(row);
      } else if (restoring || previous?.reason !== caps.reason) display({ reason: caps.reason });
    } catch {
      if (!closing) end();
      return;
    } finally {
      renewing = false;
      if (!life.signal.aborted && !closing) {
        if (offlineCheck) void renew();
        else
          refresh = setTimeout(() => {
            void renew();
          }, 1600);
      }
    }
  }
  async function review(preview: Plan, signal: AbortSignal) {
    let plan = preview;
    while (!signal.aborted && (plan.decision === 'waiting' || plan.decision === 'approved')) {
      await pause(plan.decision === 'waiting' ? 500 : 1000, signal);
      const next = await api.decision(plan);
      signal.throwIfAborted();
      if (next.decision !== plan.decision) {
        display({
          plan: next,
          message:
            next.decision === 'approved'
              ? 'Approved in the terminal. Submit once to continue.'
              : next.decision === 'denied'
                ? 'Declined in the terminal. No operation started.'
                : 'This decision is no longer available.',
        });
      }
      plan = next;
    }
    if (plan.decision === 'denied' || plan.decision === 'expired') {
      const page = await api.list();
      signal.throwIfAborted();
      display({ page });
    }
  }
  async function refreshList() {
    try {
      const page = await api.list();
      display({ page });
    } catch (e) {
      if (closing) return;
      if (invalidSession(e)) return end();
      display({
        page: { items: [], next: null },
        message: 'Record checked. Refresh activity to reload the list.',
      });
    }
  }
  async function run(task: (cap: Wire['Capabilities']) => Promise<void>) {
    if (closing || !model || navigating || !caps || offlineCheck || life.signal.aborted) return;
    navigation++;
    navigating = true;
    display({ working: true, message: '' });
    try {
      api.ensure();
      await task(caps);
    } catch (error) {
      fail(error);
    } finally {
      navigating = false;
      display({ working: false });
    }
  }
  return {
    stop,
    end,
    access,
    menu: () => (caps ? commands(caps, model?.selected ?? undefined) : []),
    async reconcileAppearance() {
      if (!reconciling || !scoped) throw new Refused(409);
      const owner = scoped;
      const { outcome, record } = await owner.preferences();
      if (scoped !== owner || !reconciling || (outcome !== 'matches' && outcome !== 'different'))
        throw new Refused(409);
      owner.discard();
      reconciling = false;
      display({});
      return { outcome, record };
    },
    offline() {
      if (pairing) return end('Pairing interrupted. Request a fresh code in the terminal.');
      if (!model || closing || life.signal.aborted) return;
      offlineCheck = { until: offlineCheck?.until ?? api.deadline() };
      mask();
      clearTimeout(refresh);
      void renew();
    },
    alive: (epoch: string) => {
      try {
        api.ensure();
        return (
          !reconciling && !closing && !offlineCheck && api.epoch() === epoch && !life.signal.aborted
        );
      } catch {
        return false;
      }
    },
    async pair(code: string, path = '/') {
      pairing = true;
      try {
        await api.pair(code);
        expire();
        await renew();
        if (!caps || life.signal.aborted) return;
        const allowed =
          path === '/' ||
          (caps.reason === 'setup'
            ? path === destinations.C01
            : path === destinations.C02 || (path === destinations.C03 && caps.history));
        if (!allowed) {
          closing = true;
          clearTimeout(refresh);
          try {
            await api.close();
            end('Page unavailable. Use the address and a fresh code from your terminal.');
          } catch {
            end('Page unavailable. Confirm tab revocation in your terminal.');
          }
          return;
        }
        const page = await api.list();
        if (closing || life.signal.aborted) return;
        api.ensure();
        model = {
          epoch: api.epoch(),
          unresolved: null,
          project: caps.project,
          reason: caps.reason,
          page,
          selected: null,
          plan: null,
          message: '',
          working: false,
        };
        display({});
      } catch {
        end(
          'Pairing failed. Type pair in the terminal for a new code and check the local installation.',
        );
      } finally {
        pairing = false;
      }
    },
    async close() {
      if (closing || life.signal.aborted) return;
      closing = true;
      release();
      mask();
      model = undefined;
      observation.abort();
      reviewing.abort();
      clearTimeout(refresh);
      try {
        await api.close();
        end('This tab was revoked.');
      } catch {
        end('Tab cleared. Confirm revocation in your terminal.');
      }
    },
    refresh: (cursor = '') =>
      run(async () => {
        const page = await api.list(cursor);
        observe(null);
        display({ page, selected: null, message: 'Activity refreshed.' });
      }),
    checkOutcome: () =>
      run(async () => {
        const id = model?.unresolved;
        if (!id) return;
        try {
          const row = await api.status(id);
          display({ unresolved: null, selected: row, message: 'Checked the stored operation.' });
          observe(row);
          await refreshList();
        } catch (e) {
          if (invalidSession(e)) return end();
          display({
            message: 'Outcome still unknown. Check this record again or inspect the local library.',
          });
        }
      }),
    select: (id: string) =>
      run(async () => {
        const row = await api.status(id);
        display({ selected: row });
        observe(row);
      }),
    plan: (row: Status | null, change?: Wire['Change'] | { kind: 'pin'; attempt: string }) =>
      run(async (cap) => {
        if (
          model?.unresolved ||
          model?.plan?.decision === 'waiting' ||
          model?.plan?.decision === 'approved'
        )
          return;
        const id = !row ? 'pin' : row.cancellable ? 'cancel' : 'reconcile';
        if (change) {
          if (change.kind === 'pin' && !cap.canPin) throw new Refused(409);
          if (row || !cap.history || !['ready', 'pinned'].includes(cap.reason) || !api.canSubmit())
            throw new Refused(429);
        } else if (!commands(cap, row ?? undefined).find((item) => item.id === id)?.enabled) return;
        const target = cap.target,
          epoch = cap.epoch;
        const next =
          change?.kind === 'pin'
            ? await api.preview({ target, epoch, action: 'pin', attempt: change.attempt })
            : change
              ? await api.preview({ target, epoch, action: 'organize', change })
              : !row
                ? await api.preview({ target, epoch, action: 'pin' })
                : row.cancellable
                  ? await api.cancel(row.operation, { target, epoch, sequence: row.sequence })
                  : await api.preview({
                      target,
                      epoch,
                      operation: row.operation,
                      sequence: row.sequence,
                      action: 'reconcile',
                    });
        reviewing.abort();
        reviewing = new AbortController();
        const { signal } = reviewing;
        display({ plan: next, message: 'Compare the reference and details in the terminal.' });
        void review(next, signal).catch((error) => {
          if (!signal.aborted) fail(error);
        });
      }),
    submit: () =>
      run(async () => {
        const plan = model?.plan;
        if (plan?.decision !== 'approved') return;
        // A previous preferences write can leave only the reserved revoke proof.
        // Wait for normal renewal and require a new press. No request went out.
        if (!api.canSubmit()) {
          display({
            message: 'No request sent. Wait for the session to renew, then submit again.',
          });
          return;
        }
        reviewing.abort();
        observation.abort();
        display({
          plan: null,
          selected: null,
          unresolved: plan.operation,
          message: 'Checking the operation record…',
        });
        let lost = false;
        try {
          await api.submit(plan);
        } catch (error) {
          if (closing) return;
          if (invalidSession(error)) return end();
          lost = true;
        }
        if (closing) return;
        // A reply, callback or terminal frame can only prompt a protected read.
        // This is deliberately a single read by the preassigned ID, never a retry.
        try {
          const row = await api.status(plan.operation);
          display({
            selected: row,
            unresolved: null,
            message: lost
              ? 'Reply interrupted. Showing the retained local record.'
              : 'Operation recorded.',
          });
          observe(row);
          await refreshList();
        } catch (error) {
          if (closing) return;
          if (invalidSession(error)) return end();
          display({
            page: { items: [], next: null },
            message: 'Outcome unknown. Check this operation before making another request.',
          });
        }
      }),
  };
}
export type Session = ReturnType<typeof session>;
