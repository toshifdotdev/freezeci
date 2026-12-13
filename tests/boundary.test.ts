import { randomUUID } from 'node:crypto';
import { describe, it, expect, vi } from 'vitest';
import { markerFor, ordered } from '@freezeci/contracts';
import { atBoundary, FreezeError } from '@freezeci/engine';

function events() {
  let clock = 0;
  let present = true;
  const log: string[] = [];
  const boundary = {
    now: () => new Date(1700000000000 + clock++).toISOString(),
    beforeExport: async () => {
      log.push('before');
    },
    visible: async () => {
      log.push('read');
      return present;
    },
    snapshot: async () => {
      log.push('snapshot');
      return { visible: present, correct: present, dump: Buffer.from('PGDMP') };
    },
    store: async () => {
      log.push('store');
    },
    cleanup: async () => {
      log.push('cleanup');
      present = false;
    },
  };
  return { boundary, log };
}
describe('one owner of capture and cleanup', () => {
  it('awaits storage before deleting the marker', async () => {
    const { boundary, log } = events();
    const result = await atBoundary(true, 'none', boundary);
    expect(log).toEqual(['read', 'before', 'snapshot', 'store', 'cleanup', 'read']);
    expect(result.database?.status).toBe('saved');
    expect(result.exportMs).toBeGreaterThanOrEqual(0);
    expect(ordered(result.timing!)).toBe(true);
    expect(result.timing?.snapshotAt).toBeNull();
  });
  it('uses the identical cleanup without export on retries and baseline', async () => {
    const { boundary, log } = events();
    const result = await atBoundary(false, 'none', boundary);
    expect(log).toEqual(['read', 'cleanup', 'read']);
    expect(result.database).toBeNull();
    expect(result.exportMs).toBeNull();
    expect(result.timing).toBeNull();
    expect(result.markerGone).toBe(true);
  });
  it.each(['timeout', 'disk-full', 'byte-limit', 'export-failed'] as const)(
    'retains cleanup on %s',
    async (reason) => {
      const { boundary, log } = events();
      if (reason === 'disk-full')
        boundary.store = async () => {
          throw Object.assign(new Error(), { code: 'ENOSPC' });
        };
      else
        boundary.snapshot = async () => {
          throw new FreezeError(
            'ENV',
            reason === 'timeout'
              ? 'Deadline exceeded'
              : reason === 'byte-limit'
                ? 'Byte limit exceeded'
                : 'Failure',
            'test',
          );
        };
      const result = await atBoundary(true, 'none', boundary);
      expect(result.database).toEqual({ status: 'failed', reason });
      expect(log.slice(-2)).toEqual(['cleanup', 'read']);
      expect(result.cleanupSucceeded).toBe(true);
    },
  );
  it('flags pre-deletion and never saves the empty snapshot', async () => {
    const { boundary } = events();
    boundary.beforeExport = boundary.cleanup;
    const result = await atBoundary(true, 'earlier-cleanup', boundary);
    expect(result.database).toEqual({ status: 'failed', reason: 'marker-missing' });
    expect(ordered(result.timing!)).toBe(false);
  });
  it('never claims correct ordering if cleanup cannot be demonstrated', async () => {
    const { boundary } = events();
    boundary.cleanup = vi.fn().mockRejectedValue(new Error());
    const result = await atBoundary(true, 'none', boundary);
    expect(result.markerGone).toBeNull();
    expect(result.cleanupSucceeded).toBe(false);
    expect(ordered(result.timing!)).toBe(false);
  });
  it('gives reruns independent markers', () => {
    const run = randomUUID();
    expect(new Set([markerFor(run, 0), markerFor(run, 1), markerFor(randomUUID(), 0)]).size).toBe(
      3,
    );
  });
});
