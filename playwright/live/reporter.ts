import type { Reporter, TestCase, TestResult } from '@playwright/test/reporter';
import { send } from './rpc.js';
export function attachment(enabled: boolean, kinds: readonly string[]) {
  if (!enabled) return 'excluded';
  if (!kinds.length) return 'missing';
  return kinds.length === 1 && kinds[0] === 'application/zip' ? 'unsupported' : 'invalid';
}
export default class ReporterBridge implements Reporter {
  private pending: Promise<unknown>[] = [];
  onTestEnd(test: TestCase, result: TestResult) {
    const key = {
      testId: test.id,
      retry: result.retry,
      worker: result.workerIndex,
      repeat: test.repeatEachIndex,
      project: test.parent.project()?.name,
      selector: test.title,
    };
    const state = attachment(
      process.env.FZ_TRACE === 'approved',
      result.attachments.slice(0, 2).map((a) => a.contentType),
    );
    this.pending.push(
      send({
        kind: 'report',
        key,
        status: result.status,
        expected: test.expectedStatus,
        attachment: state,
        check:
          result.status === 'failed' &&
          result.errors.length === 1 &&
          result.steps.some(
            (step) => step.category === 'expect' && step.error && step.title.includes('toBe'),
          )
            ? 'main-text'
            : 'unknown',
      }).catch(() => undefined),
    );
  }
  async onEnd() {
    await Promise.all(this.pending);
  }
}
