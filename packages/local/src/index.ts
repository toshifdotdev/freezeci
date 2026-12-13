import { parseDocument, type Request } from '@freezeci/contracts/v1';
import { plan, type Clock } from '@freezeci/core';
import { readDocument, summary } from '@freezeci/runtime';
export {
  openService,
  type LocalOptions,
  type ProjectOptions,
  type Call,
  type Owner,
  type Execution,
} from './service.js';
export { failure, success } from './outcomes.js';
export { Rejection } from '@freezeci/storage-local';
export { sanitized } from '@freezeci/runtime';

export async function preview(path: string) {
  return summary(await parseDocument(await readDocument(path)));
}
export function previewPlan(
  request: Request,
  ids: { operationId: string; nonce: string },
  clock: Clock,
) {
  return plan(request, ids, clock);
}
export { projects, type Options } from './projects.js';
export { advice, SetupError, editorSchema } from '@freezeci/config';
export {
  library,
  initialize,
  problem,
  StorageError,
  type Provider,
  type Command,
  type Review,
  type Publication,
  chunks,
} from '@freezeci/storage-local';
export { environments, type Approval, type RestorePlan } from '@freezeci/storage-local';
export type { Experiment, Mode, Action } from '@freezeci/storage-local';

export {
  captureSample,
  previewCapture,
  type SampleOptions,
  type SampleReview,
} from '@freezeci/storage-local';
