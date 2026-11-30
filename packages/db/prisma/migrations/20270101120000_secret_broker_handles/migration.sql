CREATE TABLE "secret_broker_handles" (
  "tokenHash" TEXT NOT NULL PRIMARY KEY,
  "userId" TEXT NOT NULL,
  "spaceId" TEXT NOT NULL,
  "botId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "origin" TEXT NOT NULL,
  "subject" TEXT NOT NULL,
  "expiresAt" TIMESTAMPTZ(3) NOT NULL,
  "consumedAt" TIMESTAMPTZ(3),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX "secret_broker_handles_expiresAt_idx" ON "secret_broker_handles"("expiresAt");
CREATE INDEX "secret_broker_handles_spaceId_userId_botId_idx" ON "secret_broker_handles"("spaceId", "userId", "botId");

ALTER TABLE "secret_broker_handles" ENABLE ROW LEVEL SECURITY;
CREATE POLICY secret_broker_handles_tenant ON "secret_broker_handles"
  USING ("spaceId" = NULLIF(current_setting('app.space_id', true), '')
    AND "userId" = NULLIF(current_setting('app.user_id', true), ''));
CREATE POLICY secret_broker_handles_system ON "secret_broker_handles"
  USING ((SELECT app_rls_bypass()));
