import { z } from "zod";
import {
  AgentBehaviorConfigV1Schema,
  AgentDependencySnapshotSchema,
  CompileReportSchema,
} from "./agent-config.js";

const Id = z.string().trim().min(1).max(200);
export const AgentDraftInputSchema = z.strictObject({
  botId: Id,
  config: AgentBehaviorConfigV1Schema,
  expectedRevisionCounter: z.number().int().nonnegative().optional(),
});
export const AgentDraftSchema = z.strictObject({
  id: Id,
  spaceId: Id,
  botId: Id,
  updatedByUserId: Id,
  revisionCounter: z.number().int().nonnegative(),
  config: AgentBehaviorConfigV1Schema,
  baseRevisionId: Id.nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type AgentDraft = z.infer<typeof AgentDraftSchema>;
export const AgentRevisionSchema = z.strictObject({
  id: Id,
  spaceId: Id,
  botId: Id,
  revisionNumber: z.number().int().positive(),
  schemaVersion: z.number().int().positive(),
  config: AgentBehaviorConfigV1Schema,
  configDigest: z.string().regex(/^[a-f0-9]{64}$/),
  dependencySnapshot: AgentDependencySnapshotSchema.nullable(),
  validationReport: CompileReportSchema.nullable(),
  changeSummary: z.string().nullable(),
  publishedByUserId: Id,
  publishedAt: z.string().datetime(),
  status: z.string(),
  createdAt: z.string().datetime(),
});
export type AgentRevision = z.infer<typeof AgentRevisionSchema>;
export const AgentRevisionReferenceSchema = z.strictObject({ botId: Id, revisionId: Id });
export const AgentPublishInputSchema = z.strictObject({
  botId: Id,
  requestKey: Id,
  changeSummary: z.string().trim().max(2_000).optional(),
});
export const AgentRollbackInputSchema = z.strictObject({
  botId: Id,
  revisionId: Id,
  requestKey: Id,
});
export const AgentHealthSchema = z.strictObject({
  status: z.enum(["READY", "WARNING", "BLOCKED", "UNPUBLISHED"]),
  report: CompileReportSchema.nullable(),
  publishedRevisionId: Id.nullable(),
});
export type AgentHealth = z.infer<typeof AgentHealthSchema>;
