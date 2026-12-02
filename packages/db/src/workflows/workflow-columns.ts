import {
  WorkflowAgentStartedPayloadSchema,
  WorkflowDefinitionV1Schema,
  WorkflowRunTerminalHookPayloadSchema,
} from "@ella/contracts";
import * as z from "zod";
import type { Prisma } from "../generated/prisma/client.js";

export const StoredWorkflowDefinitionSchema = WorkflowDefinitionV1Schema;

export const WorkflowExecutionInputSchema = z.record(
  z.string(),
  z.union([z.string(), z.number(), z.boolean(), z.null()]),
);

export const WorkflowNodeInputSchema = z.record(z.string(), z.unknown());

export const WorkflowScheduleEventPayloadSchema = z
  .object({ transitionKey: z.string().min(1).max(128) })
  .strict();

export const WorkflowExecutionEventPayloadSchema = z.union([
  WorkflowScheduleEventPayloadSchema,
  WorkflowRunTerminalHookPayloadSchema,
  WorkflowAgentStartedPayloadSchema,
  z.object({ nodeKey: z.string().min(1) }).strict(),
  z.record(z.string(), z.unknown()),
]);

export { WorkflowAgentStartedPayloadSchema, WorkflowRunTerminalHookPayloadSchema };

export function workflowJson(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value));
}
