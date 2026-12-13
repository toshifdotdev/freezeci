import { execFile } from 'node:child_process';
import { ContractError } from '@freezeci/contracts/v1';
import { deadline, type Clock } from '@freezeci/core';

// Explicit opt-in diagnostic only. No arbitrary executable, argv, environment,
// shell, unbounded output or output reflection. Never called by inspection.
export async function probeNode(signal: AbortSignal, clock: Clock): Promise<string> {
  const remaining = deadline(
    clock,
    { boundaryMs: 3000, exportMs: 3000, captureBytes: 1024 },
    signal,
  );
  const timeout = remaining();
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      ['--version'],
      {
        env: {},
        cwd: '/',
        windowsHide: true,
        shell: false,
        encoding: 'utf8',
        signal,
        timeout,
        killSignal: 'SIGKILL',
        maxBuffer: 1024,
      },
      (error, out, err) => {
        if (signal.aborted) return reject(new ContractError('cancelled'));
        if (error || err || !/^v\d+\.\d+\.\d+\n?$/.test(out))
          return reject(new ContractError(error?.killed ? 'deadline' : 'process-failed'));
        resolve(out.trim());
      },
    );
  });
}
