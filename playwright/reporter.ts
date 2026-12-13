import { join } from 'node:path';
import type { Reporter, TestCase, TestResult } from '@playwright/test/reporter';
import { Retry } from '@freezeci/contracts';
import { Report, encode, stagePath, trialPath, writeNew } from '@freezeci/engine';

/** Attachments are final at onTestEnd, even if a retry later turns the job green. */
export default class HandoffReporter implements Reporter {
  private readonly writes: Promise<void>[] = [];
  onTestEnd(test: TestCase, result: TestResult) {
    this.writes.push(this.record(test, result));
  }
  async onEnd() {
    await Promise.all(this.writes);
  }
  private async record(test: TestCase, result: TestResult) {
    try {
      const retry = Retry.parse(result.retry);
      const dir = trialPath(process.env.FZ_HOME ?? '', process.env.FZ_RUN ?? '');
      const traces = result.attachments.filter(
        (a) => a.name === 'trace' && a.contentType === 'application/zip',
      );
      const trace = traces.length === 1 ? (traces[0]?.path ?? null) : null;
      const assertion = result.annotations.some((a) => a.type === 'fixture-assertion');
      const receipt = Report.parse({
        retry,
        testId: test.id,
        outcome: result.status,
        trace,
        assertion,
      });
      await writeNew(join(stagePath(dir, retry), 'report.json'), encode(receipt));
    } catch {
      /* The finalizer treats absent reports as unfinalized attempts. */
    }
  }
  printsToStdio() {
    return false;
  }
}
