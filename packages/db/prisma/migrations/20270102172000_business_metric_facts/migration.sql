-- Historical audit rows may already have expired. Only new conversations start at known false.
ALTER TABLE "external_conversations" ADD COLUMN "hasHumanTakeover" BOOLEAN;
ALTER TABLE "external_conversations" ALTER COLUMN "hasHumanTakeover" SET DEFAULT false;
ALTER TABLE "external_effects" ADD COLUMN "toolSucceeded" BOOLEAN;

CREATE FUNCTION remember_human_takeover() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  NEW."hasHumanTakeover" := true;
  RETURN NEW;
END $$;
CREATE TRIGGER external_conversations_remember_takeover
  BEFORE INSERT OR UPDATE OF "takeoverStatus" ON "external_conversations"
  FOR EACH ROW WHEN (NEW."takeoverStatus" = 'human_active')
  EXECUTE FUNCTION remember_human_takeover();

-- A handler can finish an effect with an error result. The tool audit records its actual outcome.
CREATE FUNCTION remember_tool_outcome() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  UPDATE "external_effects"
     SET "toolSucceeded" = (NEW."action" = 'tool.completed')
   WHERE id = NEW.metadata->>'effectId' AND "runId" = NEW."runId" AND "spaceId" = NEW."spaceId"
     AND status = 'completed';
  RETURN NEW;
END $$;
CREATE TRIGGER audit_events_remember_tool_outcome
  AFTER INSERT ON "audit_events" FOR EACH ROW
  WHEN (NEW.action IN ('tool.completed', 'tool.failed') AND NEW.metadata ? 'effectId')
  EXECUTE FUNCTION remember_tool_outcome();

UPDATE "external_conversations" c SET "hasHumanTakeover" = true
WHERE c."takeoverStatus" = 'human_active' OR EXISTS (
  SELECT FROM "audit_events" a WHERE a."spaceId" = c."spaceId"
    AND a."targetType" = 'external_conversation' AND a."targetId" = c.id
    AND a.action = 'messaging.conversation.takeover' AND a.outcome = 'success'
);

-- Retention prunes a time prefix of the audit log. Within the surviving interval
-- a conversation with no successful takeover has a known negative history.
UPDATE "external_conversations" SET "hasHumanTakeover" = false
WHERE "hasHumanTakeover" IS NULL AND "createdAt" >= (SELECT min("createdAt") FROM "audit_events");

WITH latest AS (
  SELECT DISTINCT ON ("spaceId", "runId", metadata->>'effectId')
         "spaceId", "runId", metadata->>'effectId' AS id, action
  FROM "audit_events" a
  WHERE action IN ('tool.completed', 'tool.failed') AND metadata ? 'effectId'
  ORDER BY "spaceId", "runId", metadata->>'effectId', "createdAt" DESC, a.id DESC
)
UPDATE "external_effects" e SET "toolSucceeded" = (a.action = 'tool.completed')
FROM latest a WHERE e.id = a.id AND e."runId" = a."runId" AND e."spaceId" = a."spaceId"
  AND e.status = 'completed';
