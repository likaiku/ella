import * as z from "zod";
import { Id, IsoDate } from "../ids.js";
import {
  AgentBehaviorConfigV1Schema,
  AgentConfigCompatibilityReportSchema,
} from "./agent-behavior-config.js";

const ConfigDigestSchema = z.string().regex(/^sha256:[0-9a-f]{64}$/);
const ConfigSchemaVersionSchema = z.string().min(1);
const BotTargetInputSchema = z.strictObject({ botId: Id });
const ExpectedRevisionCounterSchema = z.number().int().positive();

export const BotDraftStatusSchema = z.enum(["ACTIVE", "CONFLICTED", "ARCHIVED"]);
export const BotRevisionStatusSchema = z.enum(["PUBLISHED", "RETIRED"]);

export const BotDraftSchema = z.strictObject({
  id: Id,
  botId: Id,
  baseRevisionId: Id.nullable(),
  publishedRevisionId: Id.nullable(),
  revisionCounter: ExpectedRevisionCounterSchema,
  status: BotDraftStatusSchema,
  configSchemaVersion: ConfigSchemaVersionSchema,
  config: AgentBehaviorConfigV1Schema,
  configDigest: ConfigDigestSchema,
  compatibilityReport: AgentConfigCompatibilityReportSchema,
  createdAt: IsoDate,
  updatedAt: IsoDate,
});
export type BotDraft = z.infer<typeof BotDraftSchema>;

export const BotRevisionSchema = z.strictObject({
  id: Id,
  botId: Id,
  revisionNumber: z.number().int().positive(),
  configSchemaVersion: ConfigSchemaVersionSchema,
  config: AgentBehaviorConfigV1Schema,
  configDigest: ConfigDigestSchema,
  dependencyDigest: z.string().min(1).nullable(),
  compatibilityReport: AgentConfigCompatibilityReportSchema,
  status: BotRevisionStatusSchema,
  createdAt: IsoDate,
  publishedAt: IsoDate.nullable(),
});
export type BotRevision = z.infer<typeof BotRevisionSchema>;

export const BotDraftInitializeInputSchema = BotTargetInputSchema;
export const BotDraftGetInputSchema = BotTargetInputSchema;
export const BotDraftUpdateInputSchema = BotTargetInputSchema.extend({
  expectedRevisionCounter: ExpectedRevisionCounterSchema,
  config: AgentBehaviorConfigV1Schema,
});
export const BotDraftResetInputSchema = BotTargetInputSchema.extend({
  expectedRevisionCounter: ExpectedRevisionCounterSchema,
});
export const BotRevisionsListInputSchema = BotTargetInputSchema;
export const BotRevisionGetInputSchema = BotTargetInputSchema.extend({ revisionId: Id });

const IdempotencyKeySchema = z.string().min(1).max(200);
const AcknowledgedIssueCodesSchema = z.array(z.string().min(1).max(200)).max(64).default([]);
export const BotPublishInputSchema = BotTargetInputSchema.extend({
  expectedRevisionCounter: ExpectedRevisionCounterSchema,
  expectedPublishedRevisionId: Id.nullable(),
  idempotencyKey: IdempotencyKeySchema,
  changeSummary: z.string().min(1).max(2_000).optional(),
  acknowledgedIssueCodes: AcknowledgedIssueCodesSchema,
});
export const BotRollbackInputSchema = BotTargetInputSchema.extend({
  targetRevisionId: Id,
  expectedPublishedRevisionId: Id,
  idempotencyKey: IdempotencyKeySchema,
  acknowledgedIssueCodes: AcknowledgedIssueCodesSchema,
});
export const BotPublishResultSchema = z.strictObject({
  revision: BotRevisionSchema,
  draft: BotDraftSchema,
});
export const BotRollbackResultSchema = z.strictObject({
  revision: BotRevisionSchema,
  draft: BotDraftSchema,
});

export type BotDraftInitializeInput = z.infer<typeof BotDraftInitializeInputSchema>;
export type BotDraftGetInput = z.infer<typeof BotDraftGetInputSchema>;
export type BotDraftUpdateInput = z.infer<typeof BotDraftUpdateInputSchema>;
export type BotDraftResetInput = z.infer<typeof BotDraftResetInputSchema>;
export type BotRevisionsListInput = z.infer<typeof BotRevisionsListInputSchema>;
export type BotRevisionGetInput = z.infer<typeof BotRevisionGetInputSchema>;
export type BotPublishInput = z.infer<typeof BotPublishInputSchema>;
export type BotRollbackInput = z.infer<typeof BotRollbackInputSchema>;
export type BotPublishResult = z.infer<typeof BotPublishResultSchema>;
export type BotRollbackResult = z.infer<typeof BotRollbackResultSchema>;
