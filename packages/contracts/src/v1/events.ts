import { z } from 'zod';
import { Id, Count, Timestamp } from './identity.js';
import { Diagnostic } from './diagnostic.js';

export const Progress = z
  .strictObject({
    schema: z.literal('freezeci.event/1'),
    operationId: Id,
    sequence: z.int().positive(),
    stage: z.enum(['planning', 'checked', 'blocked', 'cancelled']),
    elapsedMs: Count,
    completed: Count,
    total: Count.nullable(),
    unit: z.enum(['bytes', 'items']),
    problem: Diagnostic.nullable(),
  })
  .refine(
    (e) =>
      (e.total === null || e.completed <= e.total) &&
      (e.stage === 'blocked' || e.stage === 'cancelled') === (e.problem !== null) &&
      (e.stage === 'cancelled') === (e.problem?.reason === 'cancelled'),
  );
export type Progress = z.infer<typeof Progress>;

export const Observation = z
  .strictObject({
    schema: z.literal('freezeci.availability/1'),
    componentId: Id,
    observedAt: Timestamp,
    authority: z.enum(['local', 'reported']),
    state: z.enum([
      'unknown',
      'available',
      'missing',
      'inaccessible',
      'corrupt',
      'expired',
      'deleted',
      'excluded',
    ]),
  })
  .refine((s) => s.authority === 'local' || !['deleted', 'available'].includes(s.state));
export type Observation = z.infer<typeof Observation>;
