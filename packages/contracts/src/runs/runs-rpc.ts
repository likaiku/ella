import { oc } from "@orpc/contract";
import * as z from "zod";
import { Id, RunStatus } from "../ids.js";
import {
  RunAgentBindingViewSchema,
  RunChildrenCursorSchema,
  RunChildrenPageSchema,
  RunEventsPageSchema,
  RunViewSchema,
} from "./run-events.js";
import { RunsListOutputSchema } from "./runs.js";

const pageLimit = z.number().int().min(1).max(100).optional();
const runId = z.object({ runId: Id });
const RunControlInputSchema = runId.extend({
  idempotencyKey: z.string().min(1).max(200),
  reasonCode: z.enum(["user_stop"]).default("user_stop"),
});
const RunRetryInputSchema = runId.extend({
  idempotencyKey: z.string().min(1).max(200),
});
const RunControlResultSchema = z.object({
  runId: Id,
  status: z.enum(["cancelled", "not_active"]),
});
const RunRetryResultSchema = z.object({
  runId: Id,
  status: z.literal("queued"),
  retryRunId: Id,
});
const RunPauseInputSchema = runId.extend({
  idempotencyKey: z.string().min(1).max(200),
});
const RunResumeInputSchema = RunPauseInputSchema.extend({
  generation: z.number().int().positive(),
});
const RunPauseResultSchema = z.object({
  runId: Id,
  status: z.literal("pausing"),
  generation: z.number().int().positive(),
});
const RunResumeResultSchema = z.object({
  runId: Id,
  status: z.literal("queued"),
  generation: z.number().int().positive(),
});

export const runsRpc = {
  runs: {
    list: oc
      .input(
        z.object({
          filter: z.enum(["active", "recent"]),
          status: RunStatus.optional(),
          botId: Id.optional(),
        }),
      )
      .output(RunsListOutputSchema),
    get: oc.input(runId).output(RunViewSchema),
    agentBinding: oc.input(runId).output(RunAgentBindingViewSchema),
    events: oc
      .input(runId.extend({ cursor: z.number().int().nonnegative().optional(), limit: pageLimit }))
      .output(RunEventsPageSchema),
    children: oc
      .input(runId.extend({ cursor: RunChildrenCursorSchema.optional(), limit: pageLimit }))
      .output(RunChildrenPageSchema),
    cancel: oc.input(RunControlInputSchema).output(RunControlResultSchema),
    retry: oc.input(RunRetryInputSchema).output(RunRetryResultSchema),
    pause: oc.input(RunPauseInputSchema).output(RunPauseResultSchema),
    resume: oc.input(RunResumeInputSchema).output(RunResumeResultSchema),
  },
};
