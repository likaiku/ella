CREATE TABLE "satisfaction_ratings" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "spaceId" TEXT NOT NULL REFERENCES "spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "subjectKind" TEXT NOT NULL CHECK ("subjectKind" IN ('ticket', 'conversation')),
  "subjectId" TEXT NOT NULL,
  "rating" INTEGER NOT NULL CHECK ("rating" BETWEEN 1 AND 5),
  "solved" BOOLEAN NOT NULL,
  "feedback" TEXT NOT NULL DEFAULT '',
  "source" TEXT NOT NULL,
  "raterKind" TEXT NOT NULL,
  "raterUserId" TEXT REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (("raterKind" = 'user' AND "raterUserId" IS NOT NULL)
      OR ("raterKind" = 'visitor' AND "raterUserId" IS NULL))
);
CREATE UNIQUE INDEX "satisfaction_ratings_spaceId_subjectKind_subjectId_key"
  ON "satisfaction_ratings"("spaceId", "subjectKind", "subjectId");
CREATE INDEX "satisfaction_ratings_spaceId_submittedAt_idx" ON "satisfaction_ratings"("spaceId", "submittedAt");
ALTER TABLE "satisfaction_ratings" ENABLE ROW LEVEL SECURITY;
CREATE POLICY satisfaction_ratings_tenant ON "satisfaction_ratings"
  USING ("spaceId" = NULLIF(current_setting('app.space_id', true), ''));
CREATE POLICY satisfaction_ratings_system ON "satisfaction_ratings"
  USING ((SELECT app_rls_bypass()));
