-- Additive: the previous release never reads these columns.

ALTER TABLE "routines" ADD COLUMN "checkCommand" TEXT;

ALTER TABLE "delivery_handoffs" ADD COLUMN "checkCommand" TEXT;

ALTER TABLE "delivery_findings" ADD COLUMN "disposition" TEXT NOT NULL DEFAULT 'fix';

ALTER TABLE "delivery_findings" ADD COLUMN "reason" TEXT;

ALTER TABLE "delivery_findings" ADD COLUMN "checkPassedAt" TIMESTAMP(3);

ALTER TABLE "delivery_findings" ALTER COLUMN "ticketId" DROP NOT NULL;
