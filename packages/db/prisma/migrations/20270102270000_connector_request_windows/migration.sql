CREATE TABLE "connector_request_windows" (
  "key" TEXT PRIMARY KEY,
  "used" INTEGER NOT NULL CHECK ("used" > 0),
  "expiresAt" TIMESTAMP(3) NOT NULL
);

ALTER TABLE "connector_request_windows" ENABLE ROW LEVEL SECURITY;
CREATE POLICY connector_request_windows_system ON "connector_request_windows"
  USING ((SELECT public.app_rls_bypass()));
