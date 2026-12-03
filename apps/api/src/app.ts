import { AsyncLocalStorage } from "node:async_hooks";
import type {
  AgentContextStrategy,
  AgentRuntime,
  BillingProvider,
  ConnectorProvider,
  JobPublisher,
  ManagedConnectorProvider,
  MessagingSurface,
  NotificationProvider,
  RealtimeFanout,
  SandboxProvider,
  TransactionalEmailProvider,
  WebProvider,
} from "@ella/adapter-kit";
import { EmailRecipientRejectedError } from "@ella/adapter-kit";
import type {
  ComposioProvider,
  ConnectorRegistry,
  createRunExecutor,
  PluginRepoFetcher,
  PluginTextReader,
  RemoteConnectorDependencies,
  SafeWebFetchOptions,
  UserDeviceGateway,
} from "@ella/adapters";
import {
  BillingEmulator,
  ChatSdkMessagingSurface,
  CodexCatalogCache,
  configuredBotEmailProvider,
  configuredMeetingProviders,
  configuredMeetingSpaces,
  createApnsActivityProvider,
  createApnsVoipProvider,
  createCloudAgentConnection,
  createDubPartnerProgram,
  createLifecycleEmailSender,
  createMediaGenerationProvider,
  createPaymentWalletProvider,
  createProductAnalytics,
  createRunReconciler,
  createRunSecretWriter,
  createSecretBroker,
  createTicketChangeNotifier,
  EmailEmulator,
  ExpoPushProvider,
  installedMessaging,
  isMessagingSurfaceEnabled,
  MeetingCalendarService,
  MeetingService,
  meetingCalendarScope,
  messagingPlatformsFromEnv,
  ObjectAgentHomeStore,
  PiAgentRuntime,
  PrismaPushTokenStore,
  recoverRunCancellationCleanups,
  removePiUserSessions,
  resolveDeploymentModel,
  StripeBillingProvider,
  stripeBillingConfigFromEnv,
  UserDeviceHub,
  UserDevices,
  userDeviceForwardSecret,
  userDeviceInternalAddress,
  WorkActivities,
  withHostComputerScreen,
} from "@ella/adapters";
import { configuredMeetingMedia } from "@ella/adapters/meeting-media";
import type { DirectoryAccountChange } from "@ella/auth";
import { CLIENT_IP_HEADER, createAuth, createDirectory } from "@ella/auth";
import type { Actor } from "@ella/contracts";
import { isLocalhostOrLoopbackIp } from "@ella/contracts";
import { resolveMeetingSigningKey } from "@ella/core/node/secrets-guard";
import type { PrismaClient } from "@ella/db";
import {
  createBoardEvents,
  createThreadEvents,
  joinedOrganizationIds,
  pushSessionExpiresAt,
  runAsSystem,
} from "@ella/db";
import type { Logger } from "@ella/logging";
import { bestEffort, getLogger } from "@ella/logging";
import type { Hono } from "hono";
import {
  deleteAccountContent,
  finishStalledOrganizationDeletions,
} from "./account/account-deletion.js";
import {
  createAgentFoundation,
  createAgentRuntimeServices,
  createConnectorServices,
} from "./app/create-agent-services.js";
import { createJobServices } from "./app/create-background-services.js";
import { createInfrastructure } from "./app/create-infrastructure.js";
import type { StartedResource } from "./app/lifecycle.js";
import { createLifecycle, releaseStarted } from "./app/lifecycle.js";
import { mountHttp } from "./app/mount-http.js";
import { endUserDeviceSession } from "./auth/user-devices.js";
import { createBillingService } from "./billing/billing.js";
import { homeRetentionSweep } from "./computers/home-retention.js";
import { localSignupAdmitter } from "./computers/local-settings.js";
import { configuredEmailProvider } from "./email/email.js";
import { lifecycleEmailScheduler } from "./email/lifecycle-email.js";
import { sendWelcomeEmail } from "./email/marketing-email.js";
import { sendReferralEmails } from "./email/referral-email.js";
import type { AppEnv } from "./env.js";
import {
  actorFromMembership as actorFromMembershipImpl,
  authLibraryLogger as authLibraryLoggerImpl,
  isTrustedOrigin as isTrustedOriginImpl,
  MOBILE_AUTH_ORIGINS,
  trustedRequestOrigins as trustedRequestOriginsImpl,
  withAuthLibraryFailures as withAuthLibraryFailuresImpl,
} from "./http/auth-request.js";
import { createClientIpResolver, defaultTrustedProxies } from "./http/client-ip.js";
import { startHourlySweep } from "./http/hourly-sweep.js";
import { moveMcpArgsIntoSecrets } from "./integrations/mcp-args-migration.js";
import { createExperiments } from "./telemetry/experiments.js";

export { MOBILE_AUTH_ORIGINS };

export interface AppHandles {
  app: Hono;
  prisma: PrismaClient;
  jobs: JobPublisher;
  sandbox: SandboxProvider;
  composio?: ComposioProvider;
  connectors: ConnectorRegistry;
  messaging?: MessagingSurface;
  email?: TransactionalEmailProvider;
  notifications: NotificationProvider;
  executor: ReturnType<typeof createRunExecutor>;
  runtime: AgentRuntime;
  awaitIdle?: () => Promise<void>;
  backgroundFailures?: () => Array<{ name: string; count: number }>;
  /** Node `upgrade` listener for desktop device sockets; absent when the feature is off. */
  handleUpgrade?: UserDeviceHub["handleUpgrade"];
  /**
   * Stops this process. With `letRunsFinish`, the runs it is executing first end their turn, for
   * up to RUN_DRAIN_MS, while it claims nothing new; otherwise, or when a later stop arrives
   * without it, they are handed back at once. Either way, new runs stop at once; the rest waits
   * for `connectionsClosed`, which settles once the server has stopped taking requests.
   */
  stop: (options?: { letRunsFinish?: boolean; connectionsClosed?: Promise<void> }) => Promise<void>;
}

// Startup and everything it schedules (pollers, team chat, the in-memory job
// queue, retries) runs across tenants. Requests start without a context and get
// one per route: tenant for signed-in procedures, system for auth and webhooks.
export function createApp(overrides: CreateAppOverrides = {}): Promise<AppHandles> {
  return runAsSystem("api startup and background work", () => buildApp(overrides));
}

type CreateAppOverrides = Partial<AppEnv> & {
  prisma?: PrismaClient;
  realtime?: RealtimeFanout;
  sandbox?: SandboxProvider;
  composio?: ComposioProvider;
  /** Test-only connector providers registered beside the configured ones. */
  connectors?: ConnectorProvider[];
  pipedream?: ManagedConnectorProvider;
  messaging?: MessagingSurface;
  email?: TransactionalEmailProvider;
  notifications?: NotificationProvider;
  billing?: BillingProvider;
  remoteConnectors?: RemoteConnectorDependencies;
  pluginRepoFetcher?: PluginRepoFetcher;
  pluginMarketplaceRead?: PluginTextReader;
  modelConnectionFetch?: typeof fetch;
  paidRequestFetch?: Pick<SafeWebFetchOptions, "fetch" | "resolveHostname">;
  logger?: Logger;
  runtime?: AgentRuntime;
  contextStrategy?: AgentContextStrategy;
  /** Test-only stand-in for desktops connected to this server. */
  userDevices?: UserDeviceGateway;
  /** Test-only present moment the agent is told. */
  now?: () => Date;
  /** Test-only web search and fetch. */
  web?: WebProvider;
};

async function buildApp(overrides: CreateAppOverrides): Promise<AppHandles> {
  const started: StartedResource[] = [];
  try {
    return await buildAppWithResources(overrides, started);
  } catch (error) {
    await releaseStarted(started, overrides.logger ?? getLogger());
    throw error;
  }
}

/** Builds the app, recording each long-lived resource so a later failure can release it. */
async function buildAppWithResources(
  overrides: CreateAppOverrides,
  started: StartedResource[],
): Promise<AppHandles> {
  const {
    prisma: prismaOverride,
    realtime: realtimeOverride,
    sandbox: sandboxOverride,
    composio: composioOverride,
    connectors: connectorOverrides = [],
    pipedream: pipedreamOverride,
    messaging: messagingOverride,
    email: emailOverride,
    notifications: notificationsOverride,
    billing: billingOverride,
    remoteConnectors,
    modelConnectionFetch,
    paidRequestFetch,
    pluginRepoFetcher,
    pluginMarketplaceRead,
    logger: loggerOverride,
    runtime: runtimeOverride,
    contextStrategy,
    userDevices: userDevicesOverride,
    web,
    now,
    ...envOverrides
  } = overrides;
  // Set once push delivery is configured below; thread changes before then have no cards.
  let workActivities: WorkActivities | undefined;
  const { env, runtimeEnv, logger, prisma, pool, realtime, secrets, secretBackup } =
    await createInfrastructure({
      envOverrides,
      prisma: prismaOverride,
      logger: loggerOverride,
      realtime: realtimeOverride,
      threadChanged: (threadId) => workActivities?.threadChanged(threadId),
    });
  // Only what this call opened is released on failure; an injected client or fanout stays the
  // caller's to close, as it always was.
  if (!prismaOverride)
    started.push({
      name: "database",
      close: async () => {
        await bestEffort("disconnect database client", prisma.$disconnect());
        await bestEffort("close database pool", pool?.end());
      },
    });
  if (!realtimeOverride) started.push({ name: "realtime fanout", close: () => realtime.close() });
  started.push({ name: "secret store", close: () => secrets.close() });
  // Built before anything listens, so a bad TRUSTED_PROXIES entry stops startup.
  const clientIp = createClientIpResolver({
    // Unset trusts the proxies a stack is built with: on loopback or on the API's own networks.
    // Trusting none would make the web proxy every client, one sign-in rate-limit bucket for all.
    trustedProxies: env.trustedProxies.length > 0 ? env.trustedProxies : defaultTrustedProxies(),
    header: env.clientIpHeader,
  });
  const analytics = createProductAnalytics();
  if (analytics) started.push({ name: "analytics", close: () => analytics.flush() });
  const partnerProgram = env.dubApiKey ? createDubPartnerProgram(env.dubApiKey) : undefined;
  const events = createThreadEvents(prisma, realtime, {
    analytics,
    runSecretWriter: createRunSecretWriter(secrets),
  });
  // One broker serves the executor and the fixed host endpoint in this process.
  const secretBroker = createSecretBroker({ prisma, secretStore: secrets });
  const boardEvents = createBoardEvents(realtime);

  const { jobKind, inMemoryJobs, ownedJobPool, shutdown, runDrain, runs, jobs } = createJobServices(
    { env, prisma, realtime, pool, secretBackup },
  );
  if (ownedJobPool)
    started.push({
      name: "job database pool",
      close: () => bestEffort("close job database pool", ownedJobPool.end()),
    });
  started.push({ name: "job queue", close: () => jobs.close() });
  const ticketChanges = createTicketChangeNotifier({
    boardEvents,
    jobs,
    prisma,
    deploymentLabs: env.deploymentLabs,
  });
  const { sandbox, memoryProviders, oauthLogins, home, artifacts, memory, egressProxy } =
    await createAgentFoundation({
      env,
      prisma,
      secrets,
      jobs,
      analytics,
      realtime,
      sandbox: sandboxOverride,
    });
  if (egressProxy) started.push({ name: "sandbox egress proxy", close: () => egressProxy.close() });
  // This process registers the inbound sink, so it must hold Telegram's getUpdates connection.
  const messagingPlatforms = messagingPlatformsFromEnv(env, { pollInboundMessages: true }).filter(
    (platform) => platform.provider !== "slack" || !env.slackClientId,
  );
  const legacyMessaging =
    messagingOverride ??
    (isMessagingSurfaceEnabled(messagingPlatforms, {
      deploymentModelConfigured: env.deploymentModelConfigured,
      openSignup: env.messagingOpenSignup,
    })
      ? new ChatSdkMessagingSurface(messagingPlatforms)
      : undefined);
  const { messaging, installations: messagingInstallations } = messagingOverride
    ? { messaging: messagingOverride, installations: undefined }
    : installedMessaging(prisma, secrets, env, legacyMessaging, jobs);
  const configuredEmail = emailOverride ?? configuredEmailProvider(env);
  const localEmailEmulator =
    !configuredEmail && env.emailEmulator
      ? new EmailEmulator((message) => {
          getLogger().info("email emulator captured message", {
            "email.subject": message.subject,
          });
        })
      : undefined;
  if (localEmailEmulator && !isLocalhostOrLoopbackIp(env.apiHost)) {
    throw new Error("EMAIL_EMULATOR requires API_HOST to be a loopback host");
  }
  const email: TransactionalEmailProvider | undefined = configuredEmail ?? localEmailEmulator;
  // Our own product mail, behind the same switch as the welcome email. The worker sends it, and
  // the local emulator lives in this process, so the emulator counts only in single-process mode.
  const lifecycleEmailsEnabled =
    env.welcomeEmailEnabled && Boolean(configuredEmail ?? (inMemoryJobs ? email : undefined));
  const botEmail: TransactionalEmailProvider | undefined =
    configuredBotEmailProvider({
      smtpUrl: env.botEmailSmtpUrl,
      domain: env.inboundEmail?.domain,
    }) ?? localEmailEmulator;
  const emailErrorLogger = (message: string) => (error: unknown) => {
    if (error instanceof EmailRecipientRejectedError) {
      getLogger().warn(message, { "error.message": error.message });
    } else getLogger().error(message, error);
  };
  const onEmailError = emailErrorLogger("transactional email delivery failed");
  const stripeBilling = stripeBillingConfigFromEnv(env);
  const localBillingEmulator =
    !billingOverride && !stripeBilling && env.billingEmulator
      ? new BillingEmulator({ modelCredits: true })
      : undefined;
  if (localBillingEmulator && !isLocalhostOrLoopbackIp(env.apiHost)) {
    throw new Error("BILLING_EMULATOR requires API_HOST to be a loopback host");
  }
  const billingProvider: BillingProvider | undefined =
    billingOverride ??
    (stripeBilling ? new StripeBillingProvider(stripeBilling) : localBillingEmulator);
  const billing = billingProvider
    ? createBillingService({
        prisma,
        provider: billingProvider,
        sandbox,
        realtime,
        webOrigin: env.webOrigin,
        managedModelsAvailable: resolveDeploymentModel().configured,
        analytics,
        experiments: createExperiments(env.experiments),
        partnerProgram,
        scheduleLifecycleEmail: lifecycleEmailsEnabled
          ? lifecycleEmailScheduler({
              prisma,
              jobs,
              webOrigin: env.webOrigin,
              origin: env.authUrl,
              secret: env.authSecret,
            })
          : undefined,
      })
    : undefined;
  const modelCreditsEnabled = billing?.modelCreditsEnabled ?? false;
  await prisma.deploymentSettings.upsert({
    where: { id: "default" },
    create: {
      id: "default",
      modelCreditsEnabled,
    },
    update: { modelCreditsEnabled },
  });
  const connectors = createConnectorServices({
    runtimeEnv,
    prisma,
    secrets,
    events,
    jobs,
    network: remoteConnectors,
    primaryConnector: composioOverride,
    secondaryConnector: pipedreamOverride,
    connectors: connectorOverrides,
  });
  const { mcp, installed, stack, userCloudAgents } = connectors;
  const pushTokens = new PrismaPushTokenStore(prisma, env.encryptionKey);
  const notifications =
    notificationsOverride ??
    new ExpoPushProvider(pushTokens, {
      sessionExpiresAt: (sessionId) => pushSessionExpiresAt(prisma, sessionId),
      jobs,
      accessToken: env.expoAccessToken,
      voip: await createApnsVoipProvider(env.apnsVoip),
    });
  const activityPush = await createApnsActivityProvider(env.apnsVoip);
  if (activityPush) workActivities = new WorkActivities(prisma, env.encryptionKey, activityPush);
  const userDeviceSecret = userDeviceForwardSecret(env.encryptionKey);
  const userDeviceHub = env.userDevicesEnabled
    ? new UserDeviceHub({ prisma, address: userDeviceInternalAddress(env.apiHost, env.port) })
    : undefined;
  const userDevices = userDeviceHub
    ? new UserDevices({ prisma, forwardSecret: userDeviceSecret, hub: userDeviceHub })
    : undefined;
  const deviceSessions = {
    prisma,
    devices: userDevices ?? new UserDevices({ prisma, forwardSecret: userDeviceSecret }),
  };
  // A SCIM request records the accounts it turned off or on; the route settles them after commit.
  const directoryChanges = new AsyncLocalStorage<DirectoryAccountChange[]>();
  const directory = env.scimBearerToken
    ? await createDirectory(prisma, {
        token: env.scimBearerToken,
        secret: env.authSecret,
        baseURL: env.authUrl,
        ipAddressHeader: CLIENT_IP_HEADER,
        logger: authLibraryLogger("directory.request.failed"),
        onAccountChange: (change) => directoryChanges.getStore()?.push(change),
      })
    : undefined;
  // Organizations an account being deleted joined, kept until it is gone to count their seats again.
  const seatsAfterDeletion = new Map<string, string[]>();
  const auth = createAuth(prisma, {
    directoryProvisioning: Boolean(directory),
    analytics,
    partnerProgram,
    passwordAuth: env.passwordAuth,
    breachedPasswordCheck: env.breachedPasswordCheck,
    oidc: env.oidc,
    social: env.social,
    secret: env.authSecret,
    baseURL: env.authUrl,
    webOrigin: env.webOrigin,
    signupsEnabled: env.signupsEnabled,
    signupAllowlist: env.signupAllowlist,
    admitsSignup: env.desktopStackToken ? localSignupAdmitter(env.desktopStackToken) : undefined,
    email,
    logger: authLibraryLogger("auth.request.failed"),
    onEmailError,
    afterSignIn:
      email && env.welcomeEmailEnabled
        ? (userId, headers) =>
            sendWelcomeEmail(
              {
                prisma,
                email,
                origin: env.authUrl,
                secret: env.authSecret,
                onError: emailErrorLogger("welcome email delivery failed"),
              },
              userId,
              headers,
            )
        : undefined,
    extraOrigins: [...MOBILE_AUTH_ORIGINS, ...env.extraAuthOrigins],
    androidAppCertFingerprints: env.passkeyAndroidCertFingerprints,
    beforeDeleteUser: async (userId) => {
      // Calendar cleanup and billing run under the Space claims, before content teardown.
      await deleteAccountContent(
        {
          prisma,
          sandbox,
          home,
          jobs,
          memoryProviders,
          artifacts,
          dataDir: env.dataDir,
          messagingInstallations,
          secrets,
          events,
          billing,
          meetings,
          meetingCalendar,
        },
        userId,
      );
      await removePiUserSessions(env.dataDir, userId);
      await pushTokens
        .remove(userId)
        .catch((error) => getLogger().error("push token removal failed", error));
      // Before the rows go with the account, so its phones' cards end too.
      await workActivities
        ?.endUser(userId)
        .catch((error) => getLogger().error("live status card removal failed", error));
      if (billing) seatsAfterDeletion.set(userId, await joinedOrganizationIds(prisma, userId));
    },
    // Its memberships went with it, so the organizations it joined stop paying for its seat.
    afterDeleteUser: async (userId) => {
      const organizationIds = seatsAfterDeletion.get(userId) ?? [];
      seatsAfterDeletion.delete(userId);
      for (const organizationId of organizationIds)
        await bestEffort(
          "seat count after an account deletion",
          billing?.syncSeats(organizationId),
        );
    },
    // The session change already happened, so a registration cleanup failure must not fail sign-out.
    afterDeleteSession: async (session) => {
      await pushTokens
        .endSession(session.userId, session.id)
        .catch((error) => getLogger().error("push token removal failed", error));
      await workActivities
        ?.endSession(session.userId, session.id)
        .catch((error) => getLogger().error("live status card removal failed", error));
      await endUserDeviceSession(deviceSessions, session).catch((error) =>
        getLogger().error("user device revocation failed", error),
      );
    },
    afterReplaceSession: async (previous, session) => {
      await pushTokens
        .endSession(session.userId, previous.id, session.id)
        .catch((error) => getLogger().error("push token session update failed", error));
      await workActivities
        ?.endSession(session.userId, previous.id, session.id)
        .catch((error) => getLogger().error("live status card session update failed", error));
      await endUserDeviceSession(deviceSessions, previous, session).catch((error) =>
        getLogger().error("user device session update failed", error),
      );
    },
  });
  const oauthTokenUpgrade = auth
    .encryptStoredOAuthTokens()
    .catch((error) => getLogger().error("oauth token encryption upgrade failed", error));
  const mcpArgsMove = moveMcpArgsIntoSecrets(prisma, secrets, { signal: shutdown.signal })
    .then(({ moved }) => {
      if (moved) getLogger().info("mcp server arguments encrypted", { count: moved });
    })
    .catch((error) => {
      if (!shutdown.signal.aborted) getLogger().error("mcp server arguments move failed", error);
    });
  // One provider instance so emulator launches and polls share the same Map.
  const cloudAgent = createCloudAgentConnection({
    CLOUD_AGENT_PROVIDER: env.cloudAgentProvider,
    CURSOR_API_KEY: env.cursorApiKey,
    CLOUD_AGENT_SPACE_ID: env.cloudAgentSpaceId,
  });
  const paymentWallet = await createPaymentWalletProvider({
    PAYMENT_WALLET_PROVIDER: env.paymentWalletProvider,
    PAYMENT_WALLET_CLIENT_ID: env.paymentWalletClientId,
  });
  // One cache serves models.list, selection validation, and run-time model
  // resolution alike, so a list call warms the run path in this process.
  const codexCatalog = new CodexCatalogCache();
  // One instance: chat runs submit videos and, in single-process mode, background polls finish them.
  const mediaGeneration = createMediaGenerationProvider();
  const { meeting: meetingProvider, calendar: calendarProvider } =
    await configuredMeetingProviders();
  const meetingMediaConfig = meetingProvider && configuredMeetingMedia();
  const meetings = new MeetingService({
    prisma,
    jobs,
    events,
    provider: meetingProvider,
    spaceIds: meetingProvider && configuredMeetingSpaces(meetingProvider),
    buildJoin: meetingMediaConfig?.buildJoin,
  });
  const meetingCalendar =
    calendarProvider &&
    new MeetingCalendarService({
      prisma,
      jobs,
      provider: calendarProvider,
      webOrigin: env.webOrigin,
      oauthStateKey: resolveMeetingSigningKey(),
      enabled: (spaceId) => meetings.enabled(spaceId),
      buildJoin: meetingMediaConfig?.buildJoin ?? ((input) => input),
      publish: async ({ spaceId, userId }) => {
        await events.publishSpaceChange?.(meetingCalendarScope(spaceId, userId), "meetingCalendar");
      },
    });
  const { runtime, executor, jobHandlers, messagingDelivery, teamChat, pageRevisions } =
    createAgentRuntimeServices({
      env,
      runtimeEnv,
      connectors,
      runtime: runtimeOverride,
      deps: {
        billingEnabled: modelCreditsEnabled,
        mediaGeneration,
        meetingWork: meetingProvider && meetings.work.bind(meetings),
        meetingCalendarSync:
          meetingCalendar && (({ connectionId }) => meetingCalendar.sync(connectionId)),
        contextStrategy,
        prisma,
        codexCatalog,
        sandbox,
        memory,
        memoryProviders,
        home,
        artifacts,
        secretStore: secrets,
        secretBroker,
        secretHttp: remoteConnectors,
        notifications,
        jobs,
        events,
        onTicketChange: ticketChanges,
        email: botEmail,
        // Single-process mode answers the job here; otherwise the worker does.
        lifecycleEmail:
          email && lifecycleEmailsEnabled
            ? createLifecycleEmailSender({ prisma, email, jobs, analytics })
            : undefined,
        messaging,
        isMessagingInstallationActive: messagingInstallations
          ? (id: string) => messagingInstallations.isActive(id)
          : undefined,
        cloudAgent,
        userDevices:
          userDevicesOverride ??
          withHostComputerScreen(userDevices, {
            prisma,
            sandboxKind: env.sandboxProvider,
            url: env.sandboxOptions.hostComputerUrl,
            token: env.sandboxOptions.hostComputerToken,
          }),
        paymentWallet,
        paidRequestFetch,
        web,
        stoppingSignal: shutdown.signal,
        shutdownSignal: runDrain.signal,
        runLifetimeTimeoutMs: env.runLifetimeTimeoutMs,
        now,
      },
    });

  if (inMemoryJobs) {
    await inMemoryJobs.start(jobHandlers);
  }
  runs?.attach(jobHandlers);
  const reconciler = inMemoryJobs
    ? createRunReconciler(
        {
          prisma,
          secretStore: secrets,
          jobs,
          sandbox,
          events,
          notifications,
          runLifetimeTimeoutMs: env.runLifetimeTimeoutMs,
          cloudAgent,
          userCloudAgents,
          paymentWallet,
          mediaGeneration,
          billingEnabled: modelCreditsEnabled,
        },
        {
          reconcileRunCancellationCleanups: async () => {
            await recoverRunCancellationCleanups({ prisma, sandbox, events, jobs });
          },
        },
        { messagingDelivery, teamChat },
      )
    : undefined;
  reconciler?.start();
  const stopReferralEmails =
    email && env.welcomeEmailEnabled && billing?.referralsEnabled
      ? startHourlySweep(
          sendReferralEmails({
            prisma,
            email,
            appUrl: new URL("/app", env.webOrigin).href,
            origin: env.authUrl,
            secret: env.authSecret,
            onError: onEmailError,
          }),
          onEmailError,
        )
      : undefined;

  // Self-hosted deployments without billing keep every saved home.
  const stopHomeRetention =
    email && billingProvider && home instanceof ObjectAgentHomeStore
      ? startHourlySweep(
          homeRetentionSweep({
            prisma,
            email,
            appUrl: new URL("/app", env.webOrigin).href,
            onError: (error) => getLogger().error("saved home retention failed", error),
          }),
          (error) => getLogger().error("saved home retention failed", error),
        )
      : undefined;

  const stopOrganizationDeletions = startHourlySweep(
    finishStalledOrganizationDeletions({
      prisma,
      sandbox,
      home,
      jobs,
      memoryProviders,
      artifacts,
      dataDir: env.dataDir,
      messagingInstallations,
      secrets,
      billing,
    }),
    (error) => getLogger().error("stalled organization deletion failed", error),
  );

  // Meeting requests use a runtime with no persistent session recording.
  const meetingRuntime = new PiAgentRuntime();
  const meetingMedia =
    meetingMediaConfig &&
    meetingProvider &&
    (await import("./meetings/media/app-meeting-media.js")).appMeetingMedia({
      prisma,
      secrets,
      env,
      runtime: meetingRuntime,
      resolveModel: executor.resolveModel,
      config: meetingMediaConfig,
      billingEnabled: modelCreditsEnabled,
      providerId: meetingProvider.describe().id,
      enabled: (spaceId) => meetings.enabled(spaceId),
    });

  const { app, inFlight, messagingRuntime } = await mountHttp({
    logger,
    env,
    prisma,
    realtime,
    secrets,
    secretBroker,
    secretBrokerToken: env.secretBrokerToken,
    jobs,
    jobKind,
    sandbox,
    clientIp,
    analytics,
    auth,
    directory,
    directoryChanges,
    email,
    localEmailEmulator,
    onEmailError,
    billing,
    billingProvider,
    deviceSessions,
    userDeviceHub,
    userDevices,
    userDeviceSecret,
    pushTokens,
    workActivities,
    notifications,
    connectors,
    remoteConnectors,
    modelConnectionFetch,
    pluginRepoFetcher,
    pluginMarketplaceRead,
    cloudAgent,
    paymentWallet,
    codexCatalog,
    executor,
    runtime,
    meetingRuntime,
    meetings,
    meetingCalendar,
    meetingProvider,
    meetingMedia,
    pageRevisions,
    messaging,
    staticTeamChatProviders:
      legacyMessaging
        ?.platforms()
        .filter((platform) => platform.capabilities.groups)
        .map((platform) => platform.provider) ?? [],
    messagingInstallations,
    messagingDelivery,
    teamChat,
    memory,
    memoryProviders,
    home,
    artifacts,
    events,
    boardEvents,
    ticketChanges,
    oauthLogins,
    modelCreditsEnabled,
  });

  const stop = createLifecycle({
    runDrain,
    shutdown,
    runs,
    messagingRuntime,
    inFlight,
    auth,
    userDeviceHub,
    oauthLogins,
    stopReferralEmails,
    stopHomeRetention,
    stopOrganizationDeletions,
    reconciler,
    oauthTokenUpgrade,
    mcpArgsMove,
    botEmail,
    email,
    jobs,
    egressProxy,
    secrets,
    realtime,
    mcp,
    installed,
    prisma,
    pool,
    jobPool: ownedJobPool,
    analytics,
    logger,
  });
  return {
    app,
    prisma,
    jobs,
    sandbox,
    composio: stack.primaryConnector,
    connectors: stack.connector,
    messaging,
    email,
    notifications,
    executor,
    runtime,
    awaitIdle: inMemoryJobs ? () => inMemoryJobs.awaitIdle() : undefined,
    backgroundFailures: inMemoryJobs ? () => inMemoryJobs.failureCounts() : undefined,
    handleUpgrade: userDeviceHub?.handleUpgrade,
    stop,
  };
}

export function isTrustedOrigin(
  origin: string,
  env: Pick<AppEnv, "webOrigin" | "apiUrl" | "authUrl"> & { extraAuthOrigins?: string[] },
) {
  return isTrustedOriginImpl(origin, env);
}

export function trustedRequestOrigins(
  env: Pick<AppEnv, "webOrigin" | "apiUrl" | "authUrl"> & { extraAuthOrigins?: string[] },
) {
  return trustedRequestOriginsImpl(env);
}

export async function actorFromMembership(membership: Promise<Actor>): Promise<Actor | null> {
  return actorFromMembershipImpl(membership);
}

export function authLibraryLogger(event: string) {
  return authLibraryLoggerImpl(event);
}

export async function withAuthLibraryFailures(handle: () => Promise<Response>) {
  return withAuthLibraryFailuresImpl(handle);
}

/**
 * Some clients POST auth actions with an empty body (older phone sign-out, the web deletion code);
 * Better Auth rejects that before the endpoint runs.
 */
function _emptyAuthBodyAsJson(request: Request) {
  if (
    request.method !== "POST" ||
    request.headers.get("content-length") !== "0" ||
    request.headers.has("transfer-encoding")
  ) {
    return request;
  }
  const headers = new Headers(request.headers);
  headers.set("content-type", "application/json");
  headers.delete("content-length");
  return new Request(request, { headers, body: "{}" });
}
