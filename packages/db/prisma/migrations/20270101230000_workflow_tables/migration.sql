-- V6: Workflow tables (additive). Spec: .trae/specs/workflow-v6-orchestration/spec.md (Task 2).
-- Additive only: the previous release never reads these tables, constraints,
-- trigger, or policies. Every table carries spaceId and is RLS-protected; child
-- rows use composite (parentId, spaceId) foreign keys so a tenant cannot forge a
-- parent that belongs to another Space. No secret/token/credential columns here.

-- CreateTable
CREATE TABLE "workflow_definitions" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "draftDefinition" JSONB NOT NULL,
    "draftDigest" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "workflow_definitions_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "workflow_versions" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "workflowDefinitionId" TEXT NOT NULL,
    "versionNumber" INTEGER NOT NULL,
    "schemaVersion" INTEGER NOT NULL,
    "definition" JSONB NOT NULL,
    "definitionDigest" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PUBLISHED',
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "publishedAt" TIMESTAMP(3),
    CONSTRAINT "workflow_versions_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "workflow_executions" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "workflowDefinitionId" TEXT NOT NULL,
    "workflowVersionId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "input" JSONB,
    "output" JSONB,
    "error" JSONB,
    "startedByUserId" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "nextRunAt" TIMESTAMP(3),
    "timeoutAt" TIMESTAMP(3),
    "idempotencyKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "workflow_executions_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "workflow_node_executions" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "workflowExecutionId" TEXT NOT NULL,
    "nodeKey" TEXT NOT NULL,
    "nodeType" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "input" JSONB,
    "output" JSONB,
    "error" JSONB,
    "currentOrdinal" INTEGER,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "timeoutAt" TIMESTAMP(3),
    "nextRunAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "workflow_node_executions_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "workflow_node_attempts" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "nodeExecutionId" TEXT NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "finishedAt" TIMESTAMP(3),
    "output" JSONB,
    "error" JSONB,
    "workerId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "workflow_node_attempts_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "workflow_approvals" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "workflowExecutionId" TEXT NOT NULL,
    "nodeExecutionId" TEXT,
    "approvalObject" JSONB,
    "summary" TEXT,
    "riskLevel" TEXT NOT NULL,
    "approverUserId" TEXT,
    "approverGroupId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3),
    "decidedAt" TIMESTAMP(3),
    "decidedByUserId" TEXT,
    "decisionNote" TEXT,
    "idempotencyKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "workflow_approvals_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "workflow_execution_events" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "workflowExecutionId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "eventType" TEXT NOT NULL,
    "payload" JSONB,
    "nodeKey" TEXT,
    "actorUserId" TEXT,
    "traceId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "workflow_execution_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "workflow_definitions_spaceId_userId_idx" ON "workflow_definitions"("spaceId", "userId");
CREATE INDEX "workflow_definitions_spaceId_status_idx" ON "workflow_definitions"("spaceId", "status");
CREATE UNIQUE INDEX "workflow_definitions_id_spaceId_key" ON "workflow_definitions"("id", "spaceId");
CREATE INDEX "workflow_versions_spaceId_workflowDefinitionId_createdAt_idx" ON "workflow_versions"("spaceId", "workflowDefinitionId", "createdAt");
CREATE UNIQUE INDEX "workflow_versions_id_spaceId_key" ON "workflow_versions"("id", "spaceId");
CREATE UNIQUE INDEX "workflow_versions_workflowDefinitionId_versionNumber_key" ON "workflow_versions"("workflowDefinitionId", "versionNumber");
CREATE UNIQUE INDEX "workflow_versions_id_workflowDefinitionId_spaceId_key" ON "workflow_versions"("id", "workflowDefinitionId", "spaceId");
CREATE INDEX "workflow_executions_spaceId_status_nextRunAt_idx" ON "workflow_executions"("spaceId", "status", "nextRunAt");
CREATE INDEX "workflow_executions_workflowDefinitionId_spaceId_idx" ON "workflow_executions"("workflowDefinitionId", "spaceId");
CREATE UNIQUE INDEX "workflow_executions_id_spaceId_key" ON "workflow_executions"("id", "spaceId");
CREATE INDEX "workflow_node_executions_workflowExecutionId_spaceId_idx" ON "workflow_node_executions"("workflowExecutionId", "spaceId");
CREATE INDEX "workflow_node_executions_spaceId_status_idx" ON "workflow_node_executions"("spaceId", "status");
CREATE UNIQUE INDEX "workflow_node_executions_id_spaceId_key" ON "workflow_node_executions"("id", "spaceId");
CREATE UNIQUE INDEX "workflow_node_executions_workflowExecutionId_nodeKey_key" ON "workflow_node_executions"("workflowExecutionId", "nodeKey");
CREATE INDEX "workflow_node_attempts_nodeExecutionId_spaceId_idx" ON "workflow_node_attempts"("nodeExecutionId", "spaceId");
CREATE UNIQUE INDEX "workflow_node_attempts_nodeExecutionId_ordinal_key" ON "workflow_node_attempts"("nodeExecutionId", "ordinal");
CREATE INDEX "workflow_approvals_spaceId_status_expiresAt_idx" ON "workflow_approvals"("spaceId", "status", "expiresAt");
CREATE INDEX "workflow_approvals_workflowExecutionId_spaceId_idx" ON "workflow_approvals"("workflowExecutionId", "spaceId");
CREATE UNIQUE INDEX "workflow_approvals_id_spaceId_key" ON "workflow_approvals"("id", "spaceId");
CREATE INDEX "workflow_execution_events_workflowExecutionId_spaceId_seq_idx" ON "workflow_execution_events"("workflowExecutionId", "spaceId", "seq");
CREATE INDEX "workflow_execution_events_spaceId_createdAt_idx" ON "workflow_execution_events"("spaceId", "createdAt");
CREATE UNIQUE INDEX "workflow_execution_events_workflowExecutionId_seq_key" ON "workflow_execution_events"("workflowExecutionId", "seq");

-- AddForeignKey
ALTER TABLE "workflow_versions" ADD CONSTRAINT "workflow_versions_workflowDefinitionId_spaceId_fkey" FOREIGN KEY ("workflowDefinitionId", "spaceId") REFERENCES "workflow_definitions"("id", "spaceId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "workflow_executions" ADD CONSTRAINT "workflow_executions_workflowDefinitionId_spaceId_fkey" FOREIGN KEY ("workflowDefinitionId", "spaceId") REFERENCES "workflow_definitions"("id", "spaceId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "workflow_executions" ADD CONSTRAINT "workflow_executions_workflowVersionId_spaceId_fkey" FOREIGN KEY ("workflowVersionId", "spaceId") REFERENCES "workflow_versions"("id", "spaceId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "workflow_node_executions" ADD CONSTRAINT "workflow_node_executions_workflowExecutionId_spaceId_fkey" FOREIGN KEY ("workflowExecutionId", "spaceId") REFERENCES "workflow_executions"("id", "spaceId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "workflow_node_attempts" ADD CONSTRAINT "workflow_node_attempts_nodeExecutionId_spaceId_fkey" FOREIGN KEY ("nodeExecutionId", "spaceId") REFERENCES "workflow_node_executions"("id", "spaceId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "workflow_approvals" ADD CONSTRAINT "workflow_approvals_workflowExecutionId_spaceId_fkey" FOREIGN KEY ("workflowExecutionId", "spaceId") REFERENCES "workflow_executions"("id", "spaceId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "workflow_approvals" ADD CONSTRAINT "workflow_approvals_nodeExecutionId_spaceId_fkey" FOREIGN KEY ("nodeExecutionId", "spaceId") REFERENCES "workflow_node_executions"("id", "spaceId") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "workflow_execution_events" ADD CONSTRAINT "workflow_execution_events_workflowExecutionId_spaceId_fkey" FOREIGN KEY ("workflowExecutionId", "spaceId") REFERENCES "workflow_executions"("id", "spaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- A published WorkflowVersion is an immutable snapshot: only the controlled
-- `status` and `publishedAt` fields may change after creation. Enforced at the
-- database so even a superuser/owner cannot tamper with a published definition.
CREATE FUNCTION workflow_versions_immutable() RETURNS TRIGGER AS $$
BEGIN
  IF (
    NEW."id", NEW."spaceId", NEW."workflowDefinitionId", NEW."versionNumber",
    NEW."schemaVersion", NEW."definition", NEW."definitionDigest",
    NEW."createdByUserId", NEW."createdAt"
  ) IS DISTINCT FROM (
    OLD."id", OLD."spaceId", OLD."workflowDefinitionId", OLD."versionNumber",
    OLD."schemaVersion", OLD."definition", OLD."definitionDigest",
    OLD."createdByUserId", OLD."createdAt"
  ) THEN
    RAISE EXCEPTION 'WorkflowVersion fields are immutable; only status and publishedAt may be modified';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "workflow_versions_immutable"
  BEFORE UPDATE ON "workflow_versions"
  FOR EACH ROW EXECUTE FUNCTION workflow_versions_immutable();

-- Row level security: tenant isolation on spaceId, plus a system bypass guarded
-- by the bypass key (app_rls_bypass). Mirrors the pattern in the bot_revisions
-- migration. Tenant policy is USING-only; no WITH CHECK, so writes with a
-- mismatched spaceId are rejected by the policy rather than silently filtered.
ALTER TABLE "workflow_definitions" ENABLE ROW LEVEL SECURITY;
CREATE POLICY workflow_definitions_tenant ON "workflow_definitions"
  USING ("spaceId" = NULLIF(current_setting('app.space_id', true), ''));
CREATE POLICY workflow_definitions_system ON "workflow_definitions"
  USING ((SELECT app_rls_bypass()));

ALTER TABLE "workflow_versions" ENABLE ROW LEVEL SECURITY;
CREATE POLICY workflow_versions_tenant ON "workflow_versions"
  USING ("spaceId" = NULLIF(current_setting('app.space_id', true), ''));
CREATE POLICY workflow_versions_system ON "workflow_versions"
  USING ((SELECT app_rls_bypass()));

ALTER TABLE "workflow_executions" ENABLE ROW LEVEL SECURITY;
CREATE POLICY workflow_executions_tenant ON "workflow_executions"
  USING ("spaceId" = NULLIF(current_setting('app.space_id', true), ''));
CREATE POLICY workflow_executions_system ON "workflow_executions"
  USING ((SELECT app_rls_bypass()));

ALTER TABLE "workflow_node_executions" ENABLE ROW LEVEL SECURITY;
CREATE POLICY workflow_node_executions_tenant ON "workflow_node_executions"
  USING ("spaceId" = NULLIF(current_setting('app.space_id', true), ''));
CREATE POLICY workflow_node_executions_system ON "workflow_node_executions"
  USING ((SELECT app_rls_bypass()));

ALTER TABLE "workflow_node_attempts" ENABLE ROW LEVEL SECURITY;
CREATE POLICY workflow_node_attempts_tenant ON "workflow_node_attempts"
  USING ("spaceId" = NULLIF(current_setting('app.space_id', true), ''));
CREATE POLICY workflow_node_attempts_system ON "workflow_node_attempts"
  USING ((SELECT app_rls_bypass()));

ALTER TABLE "workflow_approvals" ENABLE ROW LEVEL SECURITY;
CREATE POLICY workflow_approvals_tenant ON "workflow_approvals"
  USING ("spaceId" = NULLIF(current_setting('app.space_id', true), ''));
CREATE POLICY workflow_approvals_system ON "workflow_approvals"
  USING ((SELECT app_rls_bypass()));

ALTER TABLE "workflow_execution_events" ENABLE ROW LEVEL SECURITY;
CREATE POLICY workflow_execution_events_tenant ON "workflow_execution_events"
  USING ("spaceId" = NULLIF(current_setting('app.space_id', true), ''));
CREATE POLICY workflow_execution_events_system ON "workflow_execution_events"
  USING ((SELECT app_rls_bypass()));
