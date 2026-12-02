import { createHash } from "node:crypto";
import type { BotPublishInput, BotRollbackInput } from "@ella/contracts";
import { stableJsonValue } from "@ella/core/node/approval-effect-key";
import * as z from "zod";
import { readJsonColumn } from "../database/json-column.js";

export type BotRevisionOperationAction = "PUBLISH" | "ROLLBACK";

export const BotRevisionOperationResultSchema = z.strictObject({
  revisionId: z.string().min(1),
  draftId: z.string().min(1),
  draftRevisionCounter: z.number().int().positive(),
  publishedRevisionId: z.string().min(1),
});
export type BotRevisionOperationResult = z.infer<typeof BotRevisionOperationResultSchema>;

export function readBotRevisionOperationResult(
  value: unknown,
  operationId: string,
): BotRevisionOperationResult {
  return readJsonColumn(
    BotRevisionOperationResultSchema,
    value,
    { table: "bot_revision_operations", column: "result", id: operationId },
    "reject",
  );
}

function acknowledgements(codes: readonly string[]): string[] {
  return [...new Set(codes)].sort();
}

export function botRevisionRequestHash(
  action: BotRevisionOperationAction,
  input: BotPublishInput | BotRollbackInput,
): string {
  const semantic =
    action === "PUBLISH"
      ? {
          action,
          botId: input.botId,
          expectedRevisionCounter: (input as BotPublishInput).expectedRevisionCounter,
          expectedPublishedRevisionId: input.expectedPublishedRevisionId,
          changeSummary: (input as BotPublishInput).changeSummary ?? null,
          acknowledgedIssueCodes: acknowledgements(input.acknowledgedIssueCodes),
        }
      : {
          action,
          botId: input.botId,
          targetRevisionId: (input as BotRollbackInput).targetRevisionId,
          expectedPublishedRevisionId: input.expectedPublishedRevisionId,
          acknowledgedIssueCodes: acknowledgements(input.acknowledgedIssueCodes),
        };
  return createHash("sha256").update(stableJsonValue(semantic)).digest("hex");
}
