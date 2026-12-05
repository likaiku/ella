import { finishRunCancellation } from "@ella/adapters";
import type { AuthorizationSubject } from "@ella/contracts";
import { WorkflowExecutionError } from "@ella/core";
import {
  assertWorkflowAllowed,
  cancelWorkflowExecution,
  createWorkflowDraft,
  decideWorkflowApproval,
  listPendingWorkflowApprovals,
  listWorkflowDefinitions,
  listWorkflowExecutions,
  listWorkflowNodeExecutions,
  publishWorkflowDraft,
  readWorkflowDefinition,
  readWorkflowExecution,
  readWorkflowQuota,
  resolveAuthorizationContext,
  retryWorkflowNode,
  startWorkflow,
  updateWorkflowDraft,
  validateWorkflowDraft,
} from "@ella/db";
import { bestEffort } from "@ella/logging";
import { cancelSpaceRunInTransaction } from "../threads/run-controls.js";
import type { RouterContext } from "./context.js";

function seesSpace(
  subject: AuthorizationSubject,
  action: "workflow:manage" | "workflow:run" | "approval:decide",
): boolean {
  return subject.permissions.some(
    (permission) =>
      permission.key === action &&
      (permission.scope === "space" || permission.scope === "organization"),
  );
}

async function access(
  ctx: RouterContext,
  actor: { userId: string; spaceId: string },
  action: "workflow:manage" | "workflow:run" | "approval:decide",
  ownerUserId: string,
  id: string,
) {
  const space = await ctx.deps.prisma.space.findUnique({
    where: { id: actor.spaceId },
    select: { organizationId: true },
  });
  if (!space) throw new WorkflowExecutionError("NOT_FOUND", "Space was not found");
  const subject = await resolveAuthorizationContext(ctx.deps.prisma, {
    userId: actor.userId,
    workspaceId: actor.spaceId,
    organizationId: space.organizationId,
  });
  assertWorkflowAllowed(subject, action, {
    id,
    organizationId: space.organizationId,
    spaceId: actor.spaceId,
    ownerUserId,
  });
  return subject;
}

export function workflowsRoutes(ctx: RouterContext) {
  const { deps, authed } = ctx;
  return {
    workflows: {
      list: authed.workflows.list.handler(async ({ context }) => {
        const subject = await access(
          ctx,
          context.actor,
          "workflow:run",
          context.actor.userId,
          context.actor.spaceId,
        );
        const rows = await listWorkflowDefinitions(deps.prisma, context.actor.spaceId);
        const visible =
          subject && seesSpace(subject, "workflow:run")
            ? rows
            : rows.filter((row) => row.createdByUserId === context.actor.userId);
        return visible.map(({ createdByUserId: _owner, ...row }) => row);
      }),
      executions: authed.workflows.executions.handler(async ({ context }) => {
        const subject = await access(
          ctx,
          context.actor,
          "workflow:run",
          context.actor.userId,
          context.actor.spaceId,
        );
        const rows = await listWorkflowExecutions(deps.prisma, context.actor.spaceId);
        const visible =
          subject && seesSpace(subject, "workflow:run")
            ? rows
            : rows.filter((row) => row.startedByUserId === context.actor.userId);
        return visible.map(({ startedByUserId: _owner, ...row }) => row);
      }),
      validate: authed.workflows.validate.handler(async ({ context, input }) => {
        await access(ctx, context.actor, "workflow:manage", context.actor.userId, "validate");
        return validateWorkflowDraft(input.definition);
      }),
      get: authed.workflows.get.handler(async ({ context, input }) => {
        const row = await readWorkflowDefinition(deps.prisma, {
          spaceId: context.actor.spaceId,
          definitionId: input.definitionId,
        });
        await access(ctx, context.actor, "workflow:run", row.createdByUserId, row.id);
        return {
          id: row.id,
          name: row.name,
          latestRevision: row.latestRevision,
          latestStatus: row.latestStatus,
          digest: row.digest,
          definition: row.definition,
        };
      }),
      update: authed.workflows.update.handler(async ({ context, input }) => {
        const row = await readWorkflowDefinition(deps.prisma, {
          spaceId: context.actor.spaceId,
          definitionId: input.definitionId,
        });
        await access(ctx, context.actor, "workflow:manage", row.createdByUserId, row.id);
        return updateWorkflowDraft(deps.prisma, {
          spaceId: context.actor.spaceId,
          definitionId: input.definitionId,
          name: input.name,
          definition: input.definition,
          quota: await readWorkflowQuota(deps.prisma, context.actor.spaceId),
        });
      }),
      create: authed.workflows.create.handler(async ({ context, input }) => {
        await access(ctx, context.actor, "workflow:manage", context.actor.userId, "create");
        return createWorkflowDraft(deps.prisma, {
          spaceId: context.actor.spaceId,
          userId: context.actor.userId,
          name: input.name,
          definition: input.definition,
          quota: await readWorkflowQuota(deps.prisma, context.actor.spaceId),
        });
      }),
      publish: authed.workflows.publish.handler(async ({ context, input }) => {
        const definition = await deps.prisma.workflowDefinition.findFirst({
          where: { id: input.definitionId, spaceId: context.actor.spaceId },
          select: { userId: true },
        });
        if (!definition) {
          throw new WorkflowExecutionError("NOT_FOUND", "Workflow definition was not found");
        }
        await access(ctx, context.actor, "workflow:manage", definition.userId, input.definitionId);
        return publishWorkflowDraft(deps.prisma, {
          spaceId: context.actor.spaceId,
          definitionId: input.definitionId,
          quota: await readWorkflowQuota(deps.prisma, context.actor.spaceId),
        });
      }),
      execution: authed.workflows.execution.handler(async ({ context, input }) => {
        const row = await readWorkflowExecution(deps.prisma, {
          spaceId: context.actor.spaceId,
          executionId: input.executionId,
        });
        await access(ctx, context.actor, "workflow:run", row.startedByUserId, row.id);
        return {
          id: row.id,
          workflowVersionId: row.workflowVersionId,
          status: row.status,
          definitionDigest: row.definitionDigest,
        };
      }),
      start: authed.workflows.start.handler(async ({ context, input }) => {
        const version = await deps.prisma.workflowVersion.findFirst({
          where: { id: input.versionId, spaceId: context.actor.spaceId },
          select: { workflowDefinition: { select: { userId: true } } },
        });
        if (!version) {
          throw new WorkflowExecutionError("NOT_FOUND", "Workflow version was not found");
        }
        await access(
          ctx,
          context.actor,
          "workflow:run",
          version.workflowDefinition.userId,
          input.versionId,
        );
        const row = await startWorkflow(
          { prisma: deps.prisma, jobs: deps.jobs },
          {
            spaceId: context.actor.spaceId,
            userId: context.actor.userId,
            versionId: input.versionId,
            input: input.input,
            quota: await readWorkflowQuota(deps.prisma, context.actor.spaceId),
          },
        );
        return {
          id: row.id,
          workflowVersionId: row.workflowVersionId,
          status: row.status,
          definitionDigest: row.definitionDigest,
        };
      }),
      cancel: authed.workflows.cancel.handler(async ({ context, input }) => {
        const existing = await readWorkflowExecution(deps.prisma, {
          spaceId: context.actor.spaceId,
          executionId: input.executionId,
        });
        await access(ctx, context.actor, "workflow:run", existing.startedByUserId, existing.id);
        const { execution: row, cancellations } = await cancelWorkflowExecution(
          deps.prisma,
          { spaceId: context.actor.spaceId, executionId: input.executionId },
          (tx, runId) =>
            cancelSpaceRunInTransaction(tx, context.actor, {
              runId,
              idempotencyKey: `workflow-cancel:${runId}`,
            }),
        );
        for (const cancellation of cancellations) {
          if (!cancellation.cleanup) continue;
          void bestEffort(
            "finish workflow run cancellation",
            finishRunCancellation(
              deps,
              context.actor,
              cancellation.cleanup,
              cancellation.controlRequestId,
            ),
          );
        }
        return {
          id: row.id,
          workflowVersionId: row.workflowVersionId,
          status: row.status,
          definitionDigest: row.definitionDigest,
        };
      }),
      nodes: authed.workflows.nodes.handler(async ({ context, input }) => {
        const row = await readWorkflowExecution(deps.prisma, {
          spaceId: context.actor.spaceId,
          executionId: input.executionId,
        });
        await access(ctx, context.actor, "workflow:run", row.startedByUserId, row.id);
        return listWorkflowNodeExecutions(deps.prisma, {
          spaceId: context.actor.spaceId,
          executionId: input.executionId,
        });
      }),
      retry: authed.workflows.retry.handler(async ({ context, input }) => {
        const row = await readWorkflowExecution(deps.prisma, {
          spaceId: context.actor.spaceId,
          executionId: input.executionId,
        });
        await access(ctx, context.actor, "workflow:run", row.startedByUserId, row.id);
        return retryWorkflowNode(
          { prisma: deps.prisma, jobs: deps.jobs },
          {
            spaceId: context.actor.spaceId,
            executionId: input.executionId,
            nodeExecutionId: input.nodeExecutionId,
          },
        );
      }),
      pendingApprovals: authed.workflows.pendingApprovals.handler(async ({ context }) => {
        const subject = await access(
          ctx,
          context.actor,
          "approval:decide",
          context.actor.userId,
          context.actor.spaceId,
        );
        const rows = await listPendingWorkflowApprovals(
          deps.prisma,
          context.actor.spaceId,
          context.actor.userId,
        );
        const visible =
          subject && seesSpace(subject, "approval:decide")
            ? rows
            : rows.filter((row) => row.startedByUserId === context.actor.userId);
        return visible.map(({ startedByUserId: _owner, ...row }) => row);
      }),
      decide: authed.workflows.decide.handler(async ({ context, input }) => {
        const approval = await deps.prisma.workflowApproval.findFirst({
          where: { id: input.approvalId, spaceId: context.actor.spaceId },
          select: { workflowExecution: { select: { startedByUserId: true } } },
        });
        if (!approval) {
          throw new WorkflowExecutionError("NOT_FOUND", "Workflow approval was not found");
        }
        await access(
          ctx,
          context.actor,
          "approval:decide",
          approval.workflowExecution.startedByUserId,
          input.approvalId,
        );
        const result = await decideWorkflowApproval(
          { prisma: deps.prisma, jobs: deps.jobs },
          {
            spaceId: context.actor.spaceId,
            actorUserId: context.actor.userId,
            approvalId: input.approvalId,
            decision: input.decision,
            presentedDigest: input.presentedDigest,
            ...(input.comment !== undefined ? { comment: input.comment } : {}),
          },
        );
        await deps.events.publishSpaceChange?.(context.actor.spaceId, "approvals");
        return result;
      }),
    },
  };
}
