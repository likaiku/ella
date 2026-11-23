import type { JobPublisher, JobQueueOrder, RealtimeFanout } from "@ella/adapter-kit";
import {
  drainRuns,
  GraphileJobPublisher,
  InMemoryJobQueue,
  RUN_DRAIN_MS,
  RunJobPublisher,
  RunStarter,
} from "@ella/adapters";
import type { Pool, PrismaClient } from "@ella/db";
import { createPool, parsePositiveInteger } from "@ella/db";
import type { AppEnv } from "../env.js";

export interface JobServicesInput {
  env: AppEnv;
  prisma: PrismaClient;
  realtime: RealtimeFanout;
  /** The shared database pool; absent when the app runs on an injected client. */
  pool?: Pool;
  /** Filled in with the queue so a secret written later gets its cleanup backup. */
  secretBackup: { jobs?: JobPublisher };
}

export interface JobServices {
  jobKind: AppEnv["wakeupDriver"];
  inMemoryJobs?: InMemoryJobQueue;
  ownedJobPool?: Pool;
  shutdown: AbortController;
  runDrain: ReturnType<typeof drainRuns>;
  runs?: RunStarter;
  jobs: JobPublisher & JobQueueOrder;
}

/**
 * The durable side of a run: where new work is published, the in-process queue a single-process
 * deployment answers itself, and the claim starter that lets this process begin chat at once.
 */
export function createJobServices(input: JobServicesInput): JobServices {
  const { env, prisma, realtime, pool, secretBackup } = input;
  const jobKind = env.wakeupDriver;
  const inMemoryJobs = jobKind === "memory" ? new InMemoryJobQueue() : undefined;
  // An injected client skips createDb, so there is no shared pool; keep a bounded one for jobs.
  let ownedJobPool: Pool | undefined;
  if (!inMemoryJobs && !pool) {
    ownedJobPool = createPool(env.databaseUrl, {
      poolMax: parsePositiveInteger(process.env.DB_POOL_MAX, 4),
      applicationName: "ella-api-jobs",
    });
  }
  const jobPool = pool ?? ownedJobPool;
  const shutdown = new AbortController();
  const runDrain = drainRuns(shutdown.signal, RUN_DRAIN_MS);
  // Chat starts in the process that receives it; the worker only takes what this one can't.
  const runs = inMemoryJobs ? undefined : new RunStarter(realtime, { signal: shutdown.signal });
  const jobs =
    inMemoryJobs ??
    new RunJobPublisher(
      prisma,
      new GraphileJobPublisher(
        jobPool ??
          (() => {
            throw new Error("Graphile job publisher requires a PostgreSQL pool");
          })(),
        prisma,
      ),
      runs!,
    );
  secretBackup.jobs = jobs;
  return { jobKind, inMemoryJobs, ownedJobPool, shutdown, runDrain, runs, jobs };
}
