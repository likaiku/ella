-- V8 Task 5: versioned channel routing policies (additive).
-- Spec: .trae/specs/channel-gateway-v8/spec.md (FR-6).
-- Additive only: the previous release never reads these tables. Both carry spaceId and are
-- RLS-protected. A policy's rules live in JSONB; every change also appends an immutable
-- version row, which a trigger protects from UPDATE.

-- CreateTable
CREATE TABLE "channel_routing_policies" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "connectionId" TEXT,
    "priority" INTEGER NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "rules" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "channel_routing_policies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "channel_routing_policy_versions" (
    "id" TEXT NOT NULL,
    "policyId" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "rules" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "channel_routing_policy_versions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "channel_routing_policies_spaceId_enabled_priority_idx" ON "channel_routing_policies"("spaceId", "enabled", "priority");

-- CreateIndex
CREATE UNIQUE INDEX "channel_routing_policy_versions_policyId_version_key" ON "channel_routing_policy_versions"("policyId", "version");

-- CreateIndex
CREATE INDEX "channel_routing_policy_versions_spaceId_policyId_idx" ON "channel_routing_policy_versions"("spaceId", "policyId");

-- AddForeignKey
ALTER TABLE "channel_routing_policy_versions" ADD CONSTRAINT "channel_routing_policy_versions_policyId_fkey" FOREIGN KEY ("policyId") REFERENCES "channel_routing_policies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A routing policy version is the rules exactly as they were published: no field may change.
CREATE FUNCTION channel_routing_policy_versions_immutable() RETURNS TRIGGER AS $$
BEGIN
  IF (
    NEW."id", NEW."policyId", NEW."spaceId", NEW."version", NEW."rules", NEW."createdAt"
  ) IS DISTINCT FROM (
    OLD."id", OLD."policyId", OLD."spaceId", OLD."version", OLD."rules", OLD."createdAt"
  ) THEN
    RAISE EXCEPTION 'ChannelRoutingPolicyVersion rows are immutable';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "channel_routing_policy_versions_immutable"
  BEFORE UPDATE ON "channel_routing_policy_versions"
  FOR EACH ROW EXECUTE FUNCTION channel_routing_policy_versions_immutable();

-- Row level security: a policy is visible only inside its own Space.
ALTER TABLE "channel_routing_policies" ENABLE ROW LEVEL SECURITY;
CREATE POLICY channel_routing_policies_tenant ON "channel_routing_policies"
  USING ("spaceId" = NULLIF(current_setting('app.space_id', true), ''));
CREATE POLICY channel_routing_policies_system ON "channel_routing_policies"
  USING ((SELECT app_rls_bypass()));

ALTER TABLE "channel_routing_policy_versions" ENABLE ROW LEVEL SECURITY;
CREATE POLICY channel_routing_policy_versions_tenant ON "channel_routing_policy_versions"
  USING ("spaceId" = NULLIF(current_setting('app.space_id', true), ''));
CREATE POLICY channel_routing_policy_versions_system ON "channel_routing_policy_versions"
  USING ((SELECT app_rls_bypass()));
