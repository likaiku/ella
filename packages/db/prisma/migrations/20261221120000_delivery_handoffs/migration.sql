-- Additive: the previous release never reads these columns or tables.

ALTER TABLE "routines" ADD COLUMN "developerBotId" TEXT;

ALTER TABLE "routines" ADD CONSTRAINT "routines_developerBotId_fkey" FOREIGN KEY ("developerBotId") REFERENCES "bots"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "delivery_handoffs" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "routineId" TEXT NOT NULL,
    "reviewBotId" TEXT NOT NULL,
    "developerBotId" TEXT NOT NULL,
    "repositoryId" INTEGER NOT NULL,
    "pullNumber" INTEGER NOT NULL,
    "headSha" TEXT,
    "reviewClosedAt" TIMESTAMP(3),
    "pageId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "delivery_handoffs_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "delivery_findings" (
    "id" TEXT NOT NULL,
    "handoffId" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "delivery_findings_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "delivery_handoffs_pageId_key" ON "delivery_handoffs"("pageId");

CREATE UNIQUE INDEX "delivery_handoffs_routineId_repositoryId_pullNumber_key" ON "delivery_handoffs"("routineId", "repositoryId", "pullNumber");

CREATE INDEX "delivery_handoffs_spaceId_idx" ON "delivery_handoffs"("spaceId");

CREATE UNIQUE INDEX "delivery_findings_ticketId_key" ON "delivery_findings"("ticketId");

CREATE INDEX "delivery_findings_handoffId_idx" ON "delivery_findings"("handoffId");

CREATE INDEX "delivery_findings_spaceId_idx" ON "delivery_findings"("spaceId");

ALTER TABLE "delivery_handoffs" ADD CONSTRAINT "delivery_handoffs_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "delivery_handoffs" ADD CONSTRAINT "delivery_handoffs_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "delivery_handoffs" ADD CONSTRAINT "delivery_handoffs_routineId_fkey" FOREIGN KEY ("routineId") REFERENCES "routines"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "delivery_handoffs" ADD CONSTRAINT "delivery_handoffs_reviewBotId_fkey" FOREIGN KEY ("reviewBotId") REFERENCES "bots"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "delivery_handoffs" ADD CONSTRAINT "delivery_handoffs_developerBotId_fkey" FOREIGN KEY ("developerBotId") REFERENCES "bots"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "delivery_handoffs" ADD CONSTRAINT "delivery_handoffs_pageId_fkey" FOREIGN KEY ("pageId") REFERENCES "pages"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "delivery_findings" ADD CONSTRAINT "delivery_findings_handoffId_fkey" FOREIGN KEY ("handoffId") REFERENCES "delivery_handoffs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "delivery_findings" ADD CONSTRAINT "delivery_findings_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "delivery_findings" ADD CONSTRAINT "delivery_findings_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "tickets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "delivery_handoffs" ENABLE ROW LEVEL SECURITY;
CREATE POLICY delivery_handoffs_tenant ON "delivery_handoffs"
  USING ("spaceId" = NULLIF(current_setting('app.space_id', true), ''));
CREATE POLICY delivery_handoffs_system ON "delivery_handoffs"
  USING ((SELECT app_rls_bypass()));

ALTER TABLE "delivery_findings" ENABLE ROW LEVEL SECURITY;
CREATE POLICY delivery_findings_tenant ON "delivery_findings"
  USING ("spaceId" = NULLIF(current_setting('app.space_id', true), ''));
CREATE POLICY delivery_findings_system ON "delivery_findings"
  USING ((SELECT app_rls_bypass()));
