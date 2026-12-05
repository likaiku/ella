import { oc } from "@orpc/contract";
import * as z from "zod";
import { Id } from "../ids.js";
import { WorkflowApprovalCommentSchema } from "./workflow-approval.js";

const WorkflowDefinitionView = z
  .object({
    id: Id,
    name: z.string(),
    latestRevision: z.number().int(),
    latestStatus: z.string(),
    digest: z.string(),
  })
  .strict();

const WorkflowExecutionView = z
  .object({
    id: Id,
    workflowVersionId: Id,
    status: z.string(),
    definitionDigest: z.string(),
  })
  .strict();

const WorkflowExecutionSummaryView = z
  .object({
    id: Id,
    workflowDefinitionId: Id,
    workflowName: z.string(),
    status: z.string(),
    startedAt: z.string().nullable(),
    finishedAt: z.string().nullable(),
  })
  .strict();

const ValidationView = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true) }).strict(),
  z
    .object({
      ok: z.literal(false),
      blocked: z.array(z.object({ code: z.string(), message: z.string() }).strict()),
    })
    .strict(),
]);

export const workflowsRpc = {
  workflows: {
    list: oc.output(z.array(WorkflowDefinitionView)),
    executions: oc.output(z.array(WorkflowExecutionSummaryView)),
    validate: oc.input(z.object({ definition: z.unknown() }).strict()).output(ValidationView),
    get: oc
      .input(z.object({ definitionId: Id }).strict())
      .output(WorkflowDefinitionView.extend({ definition: z.unknown() })),
    update: oc
      .input(
        z
          .object({
            definitionId: Id,
            name: z.string().min(1).max(120).optional(),
            definition: z.unknown().optional(),
          })
          .strict(),
      )
      .output(
        z
          .object({
            versionId: Id,
            revision: z.number().int(),
            digest: z.string(),
            status: z.literal("draft"),
          })
          .strict(),
      ),
    create: oc
      .input(z.object({ name: z.string().min(1).max(120), definition: z.unknown() }).strict())
      .output(
        z
          .object({
            id: Id,
            versionId: Id,
            revision: z.number().int(),
            digest: z.string(),
            status: z.literal("draft"),
          })
          .strict(),
      ),
    publish: oc
      .input(z.object({ definitionId: Id }).strict())
      .output(
        z.object({ versionId: Id, digest: z.string(), status: z.literal("published") }).strict(),
      ),
    execution: oc.input(z.object({ executionId: Id }).strict()).output(WorkflowExecutionView),
    start: oc
      .input(z.object({ versionId: Id, input: z.unknown().optional() }).strict())
      .output(WorkflowExecutionView),
    cancel: oc.input(z.object({ executionId: Id }).strict()).output(WorkflowExecutionView),
    nodes: oc.input(z.object({ executionId: Id }).strict()).output(
      z.array(
        z
          .object({
            id: Id,
            nodeKey: z.string(),
            status: z.string(),
            errorCode: z.string().nullable(),
          })
          .strict(),
      ),
    ),
    retry: oc.input(z.object({ executionId: Id, nodeExecutionId: Id }).strict()).output(
      z
        .object({
          nodeExecutionId: Id,
          ordinal: z.number().int().positive(),
          status: z.literal("queued"),
        })
        .strict(),
    ),
    pendingApprovals: oc.output(
      z.array(
        z
          .object({
            id: Id,
            executionId: Id,
            summary: z.string(),
            requestDigest: z.string(),
            riskLevel: z.string().min(1),
            decisionNote: z.string().nullable(),
          })
          .strict(),
      ),
    ),
    decide: oc
      .input(
        z
          .object({
            approvalId: Id,
            decision: z.enum(["approve", "reject"]),
            presentedDigest: z.string().min(1).max(200),
            comment: WorkflowApprovalCommentSchema.optional(),
          })
          .strict(),
      )
      .output(
        z
          .object({
            status: z.enum(["approved", "rejected"]),
            decisionNote: z.string().nullable(),
          })
          .strict(),
      ),
  },
};
