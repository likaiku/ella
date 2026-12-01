-- V8 Task 3: connection lifecycle and the latest health observation (additive).
-- Both credential fields are written with the same current reference so the previous
-- release can keep reading ciphertext; older rows fall back to it as well.
ALTER TABLE "messaging_installations"
  ADD COLUMN "status" TEXT NOT NULL DEFAULT 'active',
  ADD COLUMN "connectionRef" TEXT,
  ADD COLUMN "healthStatus" TEXT NOT NULL DEFAULT 'unknown',
  ADD COLUMN "healthCheckedAt" TIMESTAMP(3);
