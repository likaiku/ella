import type { JobPublisher, RealtimeFanout } from "@ella/adapter-kit";
import { InMemoryJobQueue, RunJobPublisher } from "@ella/adapters";
import type { Pool, PrismaClient } from "@ella/db";
import { describe, expect, it } from "vitest";
import type { AppEnv } from "../env.js";
import { createJobServices } from "./create-background-services.js";

const env = (wakeupDriver: string) =>
  ({ wakeupDriver, databaseUrl: "postgresql://unused" }) as AppEnv;

const prisma = {} as PrismaClient;
const realtime = {} as RealtimeFanout;

describe("createJobServices", () => {
  it("answers jobs in this process under the memory driver", () => {
    const secretBackup: { jobs?: JobPublisher } = {};
    const services = createJobServices({ env: env("memory"), prisma, realtime, secretBackup });
    expect(services.inMemoryJobs).toBeInstanceOf(InMemoryJobQueue);
    expect(services.jobs).toBe(services.inMemoryJobs);
    expect(services.runs).toBeUndefined();
    expect(services.ownedJobPool).toBeUndefined();
    expect(secretBackup.jobs).toBe(services.jobs);
    expect(services.shutdown.signal.aborted).toBe(false);
    expect(typeof services.runDrain.end).toBe("function");
  });

  it("publishes through the durable queue on a shared pool", () => {
    const secretBackup: { jobs?: JobPublisher } = {};
    const services = createJobServices({
      env: env("graphile"),
      prisma,
      realtime,
      pool: {} as Pool,
      secretBackup,
    });
    expect(services.inMemoryJobs).toBeUndefined();
    expect(services.jobs).toBeInstanceOf(RunJobPublisher);
    expect(services.runs).toBeDefined();
    expect(services.ownedJobPool).toBeUndefined();
    expect(secretBackup.jobs).toBe(services.jobs);
  });
});
