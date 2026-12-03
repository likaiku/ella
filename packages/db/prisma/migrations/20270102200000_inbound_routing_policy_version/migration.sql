ALTER TABLE "external_messages"
  ADD COLUMN "routingPolicyId" TEXT,
  ADD COLUMN "routingPolicyVersion" INTEGER,
  ADD CONSTRAINT "external_messages_routing_policy_version_check"
    CHECK (
      ("routingPolicyId" IS NULL) = ("routingPolicyVersion" IS NULL)
      AND ("routingPolicyVersion" IS NULL OR "routingPolicyVersion" > 0)
    );
