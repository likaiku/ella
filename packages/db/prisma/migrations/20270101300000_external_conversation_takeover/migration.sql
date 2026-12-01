-- V8 Task 7: conversation-level human takeover (additive).
-- Spec: .trae/specs/channel-gateway-v8/spec.md (FR-9), ADR:
-- docs/architecture/adr-channel-gateway-web-widget-and-takeover.md (D-002).
-- Additive and previous-release-safe: the previous release reads none of these columns.

ALTER TABLE "external_conversations"
  ADD COLUMN "takeoverStatus" TEXT NOT NULL DEFAULT 'bot_active',
  ADD COLUMN "takeoverUserId" TEXT,
  ADD COLUMN "takeoverStartedAt" TIMESTAMP(3),
  ADD COLUMN "takeoverExpiresAt" TIMESTAMP(3);

CREATE INDEX "external_conversations_spaceId_takeoverStatus_idx" ON "external_conversations"("spaceId", "takeoverStatus");
