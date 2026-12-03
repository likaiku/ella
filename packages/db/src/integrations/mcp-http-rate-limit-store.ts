import type { PrismaClient } from "../database/client.js";

type Connection = { id: string; revision: number };

export function mcpHttpRateLimitStore(prisma: PrismaClient) {
  return {
    async get(connection: Connection): Promise<number | undefined> {
      const row = await prisma.mcpServerHttpCooldown.findFirst({
        where: {
          serverId: connection.id,
          revision: connection.revision,
        },
        select: { retryUntil: true },
      });
      return row?.retryUntil.getTime();
    },

    async extend(connection: Connection, retryAt: number): Promise<number> {
      const [row] = await prisma.$queryRaw<Array<{ retryUntil: Date }>>`
        INSERT INTO "mcp_server_http_cooldowns" AS cooldown ("serverId", "revision", "retryUntil")
        SELECT s."id", s."revision", ${new Date(retryAt)}
        FROM "mcp_servers" s
        WHERE s."id" = ${connection.id} AND s."revision" = ${connection.revision}
        ON CONFLICT ("serverId") DO UPDATE SET
          "revision" = EXCLUDED."revision",
          "retryUntil" = CASE WHEN cooldown."revision" = EXCLUDED."revision"
            THEN GREATEST(cooldown."retryUntil", EXCLUDED."retryUntil")
            ELSE EXCLUDED."retryUntil"
          END
        WHERE cooldown."revision" <= EXCLUDED."revision"
        RETURNING "retryUntil"
      `;
      return row?.retryUntil.getTime() ?? retryAt;
    },
  };
}
