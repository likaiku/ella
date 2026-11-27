ALTER TABLE "events"
ADD COLUMN "payloadVersion" INTEGER,
ADD COLUMN "actorType" TEXT,
ADD COLUMN "actorId" TEXT,
ADD COLUMN "traceId" TEXT;
