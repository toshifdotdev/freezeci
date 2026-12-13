import { z } from 'zod';
import { Label } from './identity.js';

export const Limits = z
  .strictObject({
    exportMs: z.int().positive().max(30000),
    boundaryMs: z.int().positive().max(30000),
    captureBytes: z.int().positive().max(240000000),
  })
  .refine((l) => l.exportMs <= l.boundaryMs);
export type Limits = z.infer<typeof Limits>;
export const Policy = z
  .strictObject({
    schema: z.literal('freezeci.config/1'),
    project: Label,
    profile: Label,
    capture: z.strictObject({
      framework: z.enum(['playwright', 'manual']),
      project: Label,
      selector: Label,
      local: z.literal('manual'),
      ci: z.enum(['unexpected-failures', 'disabled']),
      retryComparison: z.boolean(),
      boundary: z.enum(['before-owned-cleanup', 'manual']),
      trace: z.enum(['excluded', 'approved']),
    }),
    data: z.strictObject({
      class: z.literal('synthetic'),
      isolation: z.literal('disposable-attempt'),
      adapter: Label,
      service: Label,
      schemaProfile: Label,
      credentialRef: Label,
    }),
    application: z.strictObject({
      service: Label,
      imageProfile: Label,
      mocks: z.array(Label).max(12),
      outbound: z.literal('denied'),
    }),
    storage: z.strictObject({
      destination: z.literal('local'),
      unpinnedDays: z.int().positive().max(36500),
    }),
    limits: Limits,
  })
  .refine((p) => {
    const ids = [p.data.service, p.application.service, ...p.application.mocks];
    return (
      new Set(ids).size === ids.length &&
      (p.capture.framework !== 'manual' || p.capture.boundary === 'manual')
    );
  });
export type Policy = z.infer<typeof Policy>;
