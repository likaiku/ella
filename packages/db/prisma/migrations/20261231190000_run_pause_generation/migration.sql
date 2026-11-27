-- Additive: existing runs have no cooperative pause request.
ALTER TABLE "runs" ADD COLUMN "pausedAt" TIMESTAMP(3);
ALTER TABLE "runs" ADD COLUMN "pauseGeneration" INTEGER NOT NULL DEFAULT 0;
