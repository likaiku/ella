-- V8 Task 2: web widget visitor sessions (additive). Spec:
-- .trae/specs/channel-gateway-v8/spec.md, ADR: docs/architecture/adr-widget-guest-identity.md.
-- Additive only: the previous release never reads this table. It carries spaceId and is
-- RLS-protected. Only token and handle hashes are stored; a token itself is never persisted.

-- CreateTable
CREATE TABLE "channel_visitor_sessions" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "visitorHandleHash" TEXT NOT NULL,
    "externalConversationId" TEXT NOT NULL,
    "origin" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "channel_visitor_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "channel_visitor_sessions_tokenHash_key" ON "channel_visitor_sessions"("tokenHash");

-- CreateIndex
CREATE UNIQUE INDEX "channel_visitor_sessions_connectionId_visitorHandleHash_key" ON "channel_visitor_sessions"("connectionId", "visitorHandleHash");

-- CreateIndex
CREATE INDEX "channel_visitor_sessions_spaceId_expiresAt_idx" ON "channel_visitor_sessions"("spaceId", "expiresAt");

-- Row level security: a visitor session is visible only inside its own Space.
ALTER TABLE "channel_visitor_sessions" ENABLE ROW LEVEL SECURITY;
CREATE POLICY channel_visitor_sessions_tenant ON "channel_visitor_sessions"
  USING ("spaceId" = NULLIF(current_setting('app.space_id', true), ''));
CREATE POLICY channel_visitor_sessions_system ON "channel_visitor_sessions"
  USING ((SELECT app_rls_bypass()));
