CREATE TABLE "mcp_server_http_cooldowns" (
  "serverId" TEXT PRIMARY KEY REFERENCES "mcp_servers" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "revision" INTEGER NOT NULL,
  "retryUntil" TIMESTAMP(3) NOT NULL
);

ALTER TABLE "mcp_server_http_cooldowns" ENABLE ROW LEVEL SECURITY;
CREATE POLICY mcp_server_http_cooldowns_visible_connection ON "mcp_server_http_cooldowns"
  USING (
    EXISTS (
      SELECT 1 FROM "mcp_servers" s WHERE s."id" = "mcp_server_http_cooldowns"."serverId"
    )
  );
