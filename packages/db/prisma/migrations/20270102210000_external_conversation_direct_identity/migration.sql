ALTER TABLE "external_conversations" ADD COLUMN "directIdentityId" TEXT;
ALTER TABLE "messaging_outbound" ADD COLUMN "directConversationId" TEXT;
