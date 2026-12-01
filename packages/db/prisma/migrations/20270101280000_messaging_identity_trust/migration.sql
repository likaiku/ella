-- V8 Task 4: trust level for external identities, and unlinked identities may have no user.
-- Additive and previous-release-safe: the previous release reads neither the new column nor
-- the relaxed nullability, and every existing row was verified through a link code.

-- CreateEnum
CREATE TYPE "MessagingTrustLevel" AS ENUM ('VERIFIED_MEMBER', 'EXTERNAL_GUEST', 'PLATFORM_ANONYMOUS');

-- AlterTable
ALTER TABLE "messaging_identities" ADD COLUMN "trustLevel" "MessagingTrustLevel" NOT NULL DEFAULT 'VERIFIED_MEMBER';

-- AlterTable
ALTER TABLE "messaging_identities" ALTER COLUMN "userId" DROP NOT NULL;
