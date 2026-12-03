CREATE TABLE "mcp_server_circuits" (
  "serverId" TEXT PRIMARY KEY REFERENCES "mcp_servers" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "revision" INTEGER NOT NULL,
  "generation" INTEGER NOT NULL,
  "failures" INTEGER NOT NULL CHECK ("failures" >= 0),
  "openUntil" TIMESTAMP(3)
);

ALTER TABLE "mcp_server_circuits" ENABLE ROW LEVEL SECURITY;
CREATE POLICY mcp_server_circuits_visible_connection ON "mcp_server_circuits"
  USING (
    EXISTS (
      SELECT 1 FROM "mcp_servers" s WHERE s."id" = "mcp_server_circuits"."serverId"
    )
  );
