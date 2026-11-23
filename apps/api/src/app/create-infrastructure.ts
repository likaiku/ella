import type { JobPublisher, RealtimeFanout, SecretStore } from "@ella/adapter-kit";
import type { RunRuntimeEnv } from "@ella/adapters";
import {
  contentKeyProviderFromEnv,
  createSecretStore,
  InMemoryRealtimeFanout,
  PostgresRealtimeFanout,
  withSecretPersistence,
  withSecretWriteAhead,
} from "@ella/adapters";
import { encryptionKeyWarning } from "@ella/core/node/secrets-guard";
import type { Pool, PrismaClient } from "@ella/db";
import {
  configureProviderTransactionPool,
  createDb,
  describeRowSecurity,
  installAuditEventStore,
  installSecurityEventStore,
  observeThreadChanges,
  parsePositiveInteger,
  rowSecurityWarning,
  timeZoneWarning,
  verifyContentKeys,
} from "@ella/db";
import type { Logger } from "@ella/logging";
import { bestEffort, createServiceLogger, installLogger, SERVICE_NAMES } from "@ella/logging";
import type { AppEnv } from "../env.js";
import { loadEnv, withEnvOverrides } from "../env.js";

export interface InfrastructureInput {
  envOverrides: Partial<AppEnv>;
  prisma?: PrismaClient;
  logger?: Logger;
  realtime?: RealtimeFanout;
  /** Live status cards are configured after infrastructure exists; before then every call is a no-op. */
  threadChanged: (threadId: string) => void;
}

export interface Infrastructure {
  env: AppEnv;
  runtimeEnv: RunRuntimeEnv;
  logger: Logger;
  prisma: PrismaClient;
  pool?: Pool;
  realtime: RealtimeFanout;
  secrets: ReturnType<typeof createSecretStore>;
  /** The job queue is built after this; a secret written before then gets no backup. */
  secretBackup: { jobs?: JobPublisher };
}

/**
 * The infrastructure every later service shares: configuration, logger, database and its pool,
 * secret storage and the realtime fanout. Built before anything listens, so a bad configuration
 * stops startup instead of a request.
 */
export async function createInfrastructure(input: InfrastructureInput): Promise<Infrastructure> {
  const env = withEnvOverrides(loadEnv(process.env), input.envOverrides);
  const runtimeEnv: RunRuntimeEnv = { ...env, inboundEmailDomain: env.inboundEmail?.domain };
  const logger = input.logger ?? createServiceLogger({ service: SERVICE_NAMES.api });
  installLogger(logger);
  const poolMax = parsePositiveInteger(process.env.DB_POOL_MAX, 4);
  configureProviderTransactionPool(poolMax);
  const created = input.prisma
    ? { prisma: input.prisma, pool: undefined }
    : createDb(env.databaseUrl, {
        poolMax,
        applicationName: "ella-api",
        keyProvider: contentKeyProviderFromEnv(),
        encryptContent: env.contentEncryption,
      });
  const pool = created.pool;
  // Recorded so a failure below releases what this call already opened, newest first.
  let realtime: RealtimeFanout | undefined;
  let secrets: SecretStore | undefined;
  try {
    const rowSecurity = rowSecurityWarning(await describeRowSecurity(created.prisma));
    if (rowSecurity) logger.warn(rowSecurity);
    const timeZone = await bestEffort("database time zone check", timeZoneWarning(created.prisma));
    if (timeZone) logger.warn(timeZone);
    const weakEncryptionKey = encryptionKeyWarning(process.env);
    if (weakEncryptionKey) logger.warn(weakEncryptionKey);
    // Every thread change this process commits also updates its users' live status cards.
    const realtimeFanout = observeThreadChanges(
      input.realtime ??
        (pool
          ? new PostgresRealtimeFanout({
              connectionString: env.realtimeDatabaseUrl,
              publisher: pool,
            })
          : new InMemoryRealtimeFanout()),
      input.threadChanged,
    );
    realtime = realtimeFanout;
    const secretBackup: { jobs?: JobPublisher } = {};
    const secretStore = withSecretWriteAhead(
      createSecretStore(env.encryptionKey, process.env, realtimeFanout),
      () => secretBackup.jobs,
    );
    secrets = secretStore;
    await secretStore.start();
    if (secretStore.describe().capabilities.degraded)
      logger.warn("Secret storage degraded; encrypted credentials remain available");
    const prisma = withSecretPersistence(created.prisma, secretStore, () => secretBackup.jobs);
    installSecurityEventStore(prisma);
    installAuditEventStore(prisma);
    const unreadableMasterKeys = await verifyContentKeys(prisma);
    if (unreadableMasterKeys.length)
      logger.error("Stored space keys need master keys that are not configured", undefined, {
        masterKeyIds: unreadableMasterKeys,
      });
    return {
      env,
      runtimeEnv,
      logger,
      prisma,
      pool,
      realtime: realtimeFanout,
      secrets: secretStore,
      secretBackup,
    };
  } catch (error) {
    if (secrets) await bestEffort("close secret store after a failed startup", secrets.close());
    if (realtime && !input.realtime)
      await bestEffort("close realtime after a failed startup", realtime.close());
    if (!input.prisma) {
      await bestEffort("disconnect database client", created.prisma.$disconnect());
      await bestEffort("close database pool", pool?.end());
    }
    throw error;
  }
}
