import type {
  AgentRuntime,
  ConnectorProvider,
  JobPublisher,
  JobQueueOrder,
  ProductAnalytics,
  RealtimeFanout,
  SandboxProvider,
  SecretStore,
} from "@ella/adapter-kit";
import type {
  ConnectorRuntime,
  ConnectorRuntimeOverrides,
  RemoteConnectorDependencies,
  RunRuntimeEnv,
  SandboxEgressProxy,
} from "@ella/adapters";
import {
  createAgentHomeStore,
  createArtifactStore,
  createConnectorRuntime,
  createRunRuntime,
  createRunSandbox,
  createRunSandboxEgressProxy,
  machineCleanupRecords,
  PiAgentRuntime,
  PiOAuthLogins,
  piSessionsRoot,
  ScriptedAgentRuntime,
  SpaceMemoryProviderResolver,
} from "@ella/adapters";
import type { ModelCredential } from "@ella/contracts";
import type { PrismaClient, ThreadEvents } from "@ella/db";
import { getLogger } from "@ella/logging";
import { MarkdownMemoryStore } from "@ella/memory";
import type { AppEnv } from "../env.js";
import { recordSignInEnded } from "../models/model-connect-analytics.js";

export interface AgentFoundationInput {
  env: AppEnv;
  prisma: PrismaClient;
  secrets: SecretStore;
  jobs: Pick<JobPublisher, "enqueue" | "cancel">;
  analytics: ProductAnalytics | undefined;
  realtime: Pick<RealtimeFanout, "subscribe">;
  /** Test-only stand-in; without it the configured sandbox provider is built. */
  sandbox?: SandboxProvider;
}

export interface AgentFoundation {
  sandbox: SandboxProvider;
  memoryProviders: SpaceMemoryProviderResolver;
  oauthLogins: PiOAuthLogins<ModelCredential>;
  home: ReturnType<typeof createAgentHomeStore>;
  artifacts: ReturnType<typeof createArtifactStore>;
  memory: MarkdownMemoryStore;
  egressProxy?: SandboxEgressProxy;
}

/**
 * The providers runs act through: where a computer lives, where memory is read and written, and
 * where uploaded files are kept. Independent of the run executor so billing and other services
 * can be built between them.
 */
export async function createAgentFoundation(input: AgentFoundationInput): Promise<AgentFoundation> {
  const { env, prisma, secrets, jobs, analytics, realtime } = input;
  const memoryProviders = new SpaceMemoryProviderResolver(prisma, secrets);
  const oauthLogins = new PiOAuthLogins<ModelCredential>(undefined, { prisma, secrets }, (ended) =>
    recordSignInEnded(analytics, ended),
  );
  const home = createAgentHomeStore(env.dataDir, prisma, process.env, env.workspaceSaveLimits);
  void home.removeStaleStaging().catch((error) => getLogger().error("home staging cleanup", error));
  const artifacts = createArtifactStore(env.dataDir, prisma);
  const memory = new MarkdownMemoryStore(prisma);
  const configuredProxyUrl =
    env.sandboxProvider === "docker" ? env.sandboxOptions.sandboxEgressProxyUrl : undefined;
  const egressProxy =
    configuredProxyUrl && env.sandboxSupervisorToken
      ? await createRunSandboxEgressProxy({
          prisma,
          secret: env.sandboxSupervisorToken,
          url: configuredProxyUrl,
          realtime,
        })
      : undefined;
  let sandbox: SandboxProvider;
  try {
    sandbox =
      input.sandbox ??
      (await createRunSandbox(env.sandboxProvider, {
        ...env.sandboxOptions,
        supervisorUrl: env.sandboxSupervisorUrl,
        supervisorToken: env.sandboxSupervisorToken,
        // A strict Run must never receive a configured URL unless this process composed the
        // matching authenticated listener. Without one, Docker's strict provision fails closed.
        sandboxEgressProxyUrl: egressProxy?.url,
        sandboxEgressCaCertificate: egressProxy?.caCertificate,
        dataDir: env.dataDir,
        prisma,
        secrets,
        unreferencedMachines: machineCleanupRecords(jobs),
      }));
  } catch (error) {
    await egressProxy?.close();
    throw error;
  }
  return { sandbox, memoryProviders, oauthLogins, home, artifacts, memory, egressProxy };
}

export interface ConnectorServicesInput {
  runtimeEnv: RunRuntimeEnv;
  prisma: PrismaClient;
  secrets: SecretStore;
  events: ThreadEvents;
  jobs: JobPublisher & JobQueueOrder;
  network?: RemoteConnectorDependencies;
  primaryConnector?: ConnectorRuntimeOverrides["primaryConnector"];
  secondaryConnector?: ConnectorRuntimeOverrides["secondaryConnector"];
  /** Test-only connector providers registered beside the configured ones. */
  connectors?: ConnectorProvider[];
}

/** The connector runtime every conversation, tool and integration route shares. */
export function createConnectorServices(input: ConnectorServicesInput): ConnectorRuntime {
  const { runtimeEnv, prisma, secrets, events, jobs } = input;
  return createConnectorRuntime(
    runtimeEnv,
    { prisma, secrets, events, jobs },
    {
      network: input.network,
      primaryConnector: input.primaryConnector,
      secondaryConnector: input.secondaryConnector,
      connectors: input.connectors,
    },
  );
}

/** The agent runtime this process asks, and the page-revision runtime beside it. */
export function createAgentRuntime(input: { env: AppEnv; runtime?: AgentRuntime }): AgentRuntime {
  const { env, runtime } = input;
  if (runtime) return runtime;
  return env.agentRuntime === "scripted"
    ? new ScriptedAgentRuntime()
    : new PiAgentRuntime({
        sessionRoot: env.piSessionRecording ? piSessionsRoot(env.dataDir) : undefined,
      });
}

type RunRuntimeDeps = Parameters<typeof createRunRuntime>[2];

export interface AgentRuntimeServicesInput {
  env: AppEnv;
  runtimeEnv: RunRuntimeEnv;
  connectors: ConnectorRuntime;
  runtime?: AgentRuntime;
  /** Everything `createRunRuntime` needs except the runtimes this file builds. */
  deps: Omit<RunRuntimeDeps, "runtime" | "pageRevisionRuntime">;
}

/**
 * The run executor and the delivery it feeds: one assembled here, so `app.ts` only says what a
 * run needs and never how the pieces connect.
 */
export function createAgentRuntimeServices(input: AgentRuntimeServicesInput) {
  const runtime = createAgentRuntime({ env: input.env, runtime: input.runtime });
  const result = createRunRuntime(input.runtimeEnv, input.connectors, {
    ...input.deps,
    runtime,
    pageRevisionRuntime: input.runtime ?? new PiAgentRuntime(),
  });
  return { baseRuntime: runtime, ...result };
}
