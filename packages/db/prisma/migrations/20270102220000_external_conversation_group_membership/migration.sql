ALTER TABLE "external_conversations" ADD COLUMN "groupMembershipId" TEXT;
ALTER TABLE "messaging_outbound" ADD COLUMN "groupConversationId" TEXT;
