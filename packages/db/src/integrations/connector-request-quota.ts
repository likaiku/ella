import type { PrismaClient } from "../database/client.js";
import { runAsSystem } from "../database/row-security.js";
import { withTransactionRetry } from "../database/transaction-retry.js";

export interface ConnectorRequestQuota {
  key: string;
  limit: number;
  windowSeconds: number;
}

class ExhaustedQuota extends Error {
  constructor(readonly retryAt: number) {
    super("Connector request quota exhausted");
  }
}

/** Returns the quota reset time when the request was refused and all debits were rolled back. */
export async function reserveConnectorRequest(
  prisma: PrismaClient,
  quotas: readonly ConnectorRequestQuota[],
  signal?: AbortSignal,
): Promise<number | undefined> {
  if (!quotas.length) return undefined;
  signal?.throwIfAborted();
  const ordered = [...quotas].sort((a, b) => {
    if (a.key === b.key) return 0;
    return a.key < b.key ? -1 : 1;
  });
  try {
    await runAsSystem("reserve configured connector request quotas", () =>
      withTransactionRetry(() =>
        prisma.$transaction(async (tx) => {
          signal?.throwIfAborted();
          for (const { key, limit, windowSeconds } of ordered) {
            const [reserved] = await tx.$queryRaw<Array<{ key: string }>>`
            INSERT INTO "connector_request_windows" AS quota ("key", "used", "expiresAt")
            VALUES (
              ${key}, 1,
              (CURRENT_TIMESTAMP AT TIME ZONE 'UTC') + ${windowSeconds}::int * interval '1 second'
            )
            ON CONFLICT ("key") DO UPDATE SET
              "used" = CASE WHEN quota."expiresAt" <= (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')
                THEN 1 ELSE quota."used" + 1 END,
              "expiresAt" = CASE WHEN quota."expiresAt" <= (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')
                THEN EXCLUDED."expiresAt" ELSE quota."expiresAt" END
            WHERE quota."expiresAt" <= (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')
              OR quota."used" < ${limit}
            RETURNING "key"
          `;
            if (!reserved) {
              const { expiresAt } = await tx.connectorRequestWindow.findUniqueOrThrow({
                where: { key },
                select: { expiresAt: true },
              });
              throw new ExhaustedQuota(expiresAt.getTime());
            }
          }
          signal?.throwIfAborted();
        }),
      ),
    );
    return undefined;
  } catch (error) {
    if (error instanceof ExhaustedQuota) return error.retryAt;
    throw error;
  }
}
