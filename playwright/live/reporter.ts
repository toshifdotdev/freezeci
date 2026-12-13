import type { Reporter, TestCase, TestResult } from '@playwright/test/reporter';
import { send } from './rpc.js';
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
    const attachment =
      process.env.FZ_TRACE === 'excluded'
        ? 'excluded'
        : !result.attachments.length
          ? 'missing'
          : result.attachments.length === 1 &&
              result.attachments[0]?.contentType === 'application/zip'
            ? 'unsupported'
            : 'invalid';
    this.pending.push(
      send({
        kind: 'report',
        key,
        status: result.status,
        expected: test.expectedStatus,
        attachment,
      }).catch(() => undefined),
    );
  }
  async onEnd() {
    await Promise.all(this.pending);
  }
}
