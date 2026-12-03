import type { PrismaClient } from "../database/client.js";
import { Prisma } from "../database/client.js";
import type { HeldLease } from "../database/leases.js";
import { assertLeaseHeld } from "../database/leases.js";
import { withTransactionRetry } from "../database/transaction-retry.js";

type Connection = { id: string; revision: number };

export type McpCircuitPolicy = { failureThreshold: number; openSeconds: number };

const openDeadline = (seconds: number) =>
  Prisma.sql`(CURRENT_TIMESTAMP AT TIME ZONE 'UTC') + ${seconds}::int * interval '1 second'`;

export function mcpServerCircuitStore(prisma: PrismaClient, policy: McpCircuitPolicy) {
  return {
    async read(connection: Connection) {
      const [row] = await prisma.$queryRaw<
        Array<{ generation: number; openUntil: Date | null; waiting: boolean }>
      >`
        SELECT "generation", "openUntil",
          COALESCE("openUntil" > (CURRENT_TIMESTAMP AT TIME ZONE 'UTC'), false) AS "waiting"
        FROM "mcp_server_circuits"
        WHERE "serverId" = ${connection.id} AND "revision" = ${connection.revision}
      `;
      return row ?? { generation: 0, openUntil: null, waiting: false };
    },

    async recordClosedFailure(connection: Connection, generation: number): Promise<boolean> {
      const threshold = policy.failureThreshold;
      const deadline = openDeadline(policy.openSeconds);
      const [changed] = await prisma.$queryRaw<Array<{ openUntil: Date | null }>>`
        INSERT INTO "mcp_server_circuits" AS circuit ("serverId", "revision", "generation", "failures", "openUntil")
        SELECT s."id", s."revision", CASE WHEN ${threshold} = 1 THEN 1 ELSE 0 END, 1,
          CASE WHEN ${threshold} = 1 THEN ${deadline} END
        FROM "mcp_servers" s
        WHERE s."id" = ${connection.id} AND s."revision" = ${connection.revision}
        ON CONFLICT ("serverId") DO UPDATE SET
          "revision" = EXCLUDED."revision",
          "failures" = CASE WHEN circuit."revision" = EXCLUDED."revision" THEN circuit."failures" + 1 ELSE 1 END,
          "generation" = CASE WHEN circuit."revision" = EXCLUDED."revision"
            THEN circuit."generation" + CASE WHEN circuit."failures" + 1 >= ${threshold} THEN 1 ELSE 0 END
            ELSE EXCLUDED."generation" END,
          "openUntil" = CASE WHEN circuit."revision" = EXCLUDED."revision"
            THEN CASE WHEN circuit."failures" + 1 >= ${threshold} THEN ${deadline} END
            ELSE EXCLUDED."openUntil" END
        WHERE (circuit."revision" < EXCLUDED."revision" AND ${generation} = 0)
          OR (circuit."revision" = EXCLUDED."revision"
            AND circuit."generation" = ${generation} AND circuit."openUntil" IS NULL)
        RETURNING "openUntil"
      `;
      return changed?.openUntil != null;
    },

    async resetClosedFailures(connection: Connection, generation: number): Promise<void> {
      await prisma.mcpServerCircuit.updateMany({
        where: {
          serverId: connection.id,
          revision: connection.revision,
          generation,
          openUntil: null,
          failures: { gt: 0 },
        },
        data: { failures: 0 },
      });
    },

    async finishRecovery(
      connection: Connection,
      generation: number,
      lease: HeldLease,
      outcome: "close" | "reopen",
    ): Promise<boolean> {
      return withTransactionRetry(() =>
        prisma.$transaction(async (tx) => {
          await assertLeaseHeld(tx, lease);
          const deadline =
            outcome === "reopen" ? openDeadline(policy.openSeconds) : Prisma.sql`NULL`;
          const updated = await tx.$executeRaw`
            UPDATE "mcp_server_circuits" AS circuit
            SET "generation" = circuit."generation" + 1,
              "openUntil" = ${deadline},
              "failures" = ${outcome === "reopen" ? policy.failureThreshold : 0}
            FROM "mcp_servers" s
            WHERE s."id" = circuit."serverId" AND s."revision" = circuit."revision"
              AND circuit."serverId" = ${connection.id} AND circuit."revision" = ${connection.revision}
              AND circuit."generation" = ${generation} AND circuit."openUntil" IS NOT NULL
          `;
          return updated === 1;
        }),
      );
    },
  };
}
