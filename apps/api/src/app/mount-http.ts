import type { AsyncLocalStorage } from "node:async_hooks";
import { createHmac } from "node:crypto";
import type {
  AgentRuntime,
  BillingProvider,
  JobPublisher,
  JobQueueOrder,
  MessagingSurface,
  NotificationProvider,
  ProductAnalytics,
  RealtimeFanout,
  SandboxProvider,
  SecretStore,
  TransactionalEmailProvider,
} from "@ella/adapter-kit";
import type {
  ConnectorRuntime,
  createRunExecutor,
  MeetingCalendarService,
  MeetingService,
  SecretBroker,
  UserDeviceHub,
  UserDevices,
} from "@ella/adapters";
import {
  createWidgetIntake,
  loadAttachmentScanner,
  messagingAddresses,
  verifyModelServesAgents,
} from "@ella/adapters";
import type { createAuth, createDirectory, DirectoryAccountChange } from "@ella/auth";
import { isBlockedAuthPath, publicSignInProviders } from "@ella/auth";
import type { AuthCapabilities } from "@ella/contracts";
import { PLUGIN_SUBMISSIONS_PATH, SERVER_BUILD_HEADER } from "@ella/contracts";
import type { PrismaClient, ThreadEvents } from "@ella/db";
import { databaseOutage, resolveWorkspace, runAsSystem } from "@ella/db";
import type { Logger } from "@ella/logging";
import { enrichLogContext, getLogger } from "@ella/logging";
import { requestLogging } from "@ella/logging/hono";
import { onError } from "@orpc/server";
import { RPCHandler } from "@orpc/server/fetch";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { mountAccountExportRoute } from "../account/account-export.js";
import { mountAccountImportRoute } from "../account/account-import.js";
import { settleDirectoryChange } from "../account/account-status.js";
import { mountAuditExportRoute } from "../account/audit-export.js";
import { createAuthResponseAudit } from "../auth/security-audit.js";
import type { endUserDeviceSession } from "../auth/user-devices.js";
import { mountUserDeviceRoutes } from "../auth/user-devices.js";
import type { createBillingService } from "../billing/billing.js";
import { mountBillingRoutes } from "../billing/billing-webhook.js";
import { createSpeechSummarizer } from "../calls/speech-summary.js";
import { mountVoiceHttpRoutes } from "../calls/voice.js";
import { mountLocalComputerHost } from "../computers/local-settings.js";
import { mountScreenTarget } from "../computers/screen-proxy.js";
import { storeInboundAttachment } from "../content/artifacts.js";
import { mountSharedPages } from "../content/shared-pages.js";
import { mountEmailInboundRoute } from "../email/email-inbound.js";
import { marketingEmailRoutes } from "../email/marketing-email.js";
import type { AppEnv } from "../env.js";
import { mountAppAssociation, nativePasskeys } from "../http/app-association.js";
import {
  isTrustedOrigin,
  withAuthLibraryFailures,
  workspaceFromMembership,
} from "../http/auth-request.js";
import { clientBuildMiddleware, readDeployedWebBuild } from "../http/client-build.js";
import type { createClientIpResolver } from "../http/client-ip.js";
import { clientIpMiddleware, requestClientIp, withClientIp } from "../http/client-ip.js";
import { healthRoutes } from "../http/health.js";
import { trackInFlightRequests } from "../http/in-flight-requests.js";
import { mountApiRequestBodyLimits, rpcBodyLimit } from "../http/request-body-limit.js";
import { mountScriptAssets } from "../http/script-assets.js";
import { SYSTEM_CONTEXT_PATHS } from "../http/system-context-routes.js";
import { pluginSubmissionRoutes } from "../integrations/plugin-submissions.js";
import { mountMeetingCalendarHttp } from "../meetings/calendar/calendar-routes.js";
import { createMeetingAnswers } from "../meetings/meeting-answers.js";
import { mountMeetingWebhook } from "../meetings/meeting-routes.js";
import { startMessagingRuntime } from "../messaging/messaging-runtime.js";
import { mountMessagingWidgetRoutes } from "../messaging/messaging-widget.js";
import { createRouter } from "../router.js";
import {
  DATABASE_RETRY_AFTER_SECONDS,
  handleHttpError,
  handleRpcError,
  requestHitDatabaseOutage,
} from "../rpc-errors.js";
import { mountSecretBrokerRoute } from "../secrets/secret-broker-route.js";
import { afterSpaceDeparture } from "../spaces/space-departure.js";
import { cspReportRoutes } from "../telemetry/csp-report.js";
import { monitoringRoutes } from "../telemetry/monitoring.js";
import { mountWebhookHttpRoutes } from "../webhooks/webhook.js";

type RouterDeps = Parameters<typeof createRouter>[0];

export interface HttpMountInput {
  logger: Logger;
  env: AppEnv;
  prisma: PrismaClient;
  realtime: RealtimeFanout;
  secrets: SecretStore;
  secretBroker?: SecretBroker;
  secretBrokerToken?: string;
  jobs: JobPublisher & JobQueueOrder;
  jobKind: AppEnv["wakeupDriver"];
  sandbox: SandboxProvider;
  clientIp: ReturnType<typeof createClientIpResolver>;
  analytics: ProductAnalytics | undefined;
  auth: ReturnType<typeof createAuth>;
  directory?: Awaited<ReturnType<typeof createDirectory>>;
  directoryChanges: AsyncLocalStorage<DirectoryAccountChange[]>;
  email?: TransactionalEmailProvider;
  localEmailEmulator?: { sent: unknown[] };
  onEmailError: (error: unknown) => void;
  billing?: ReturnType<typeof createBillingService>;
  billingProvider?: BillingProvider;
  deviceSessions: Parameters<typeof endUserDeviceSession>[0];
  userDeviceHub?: UserDeviceHub;
  userDevices?: UserDevices;
  userDeviceSecret: string;
  pushTokens: RouterDeps["pushTokens"];
  workActivities?: RouterDeps["workActivities"];
  notifications: NotificationProvider;
  connectors: ConnectorRuntime;
  remoteConnectors: RouterDeps["remoteConnectors"];
  modelConnectionFetch?: RouterDeps["modelConnectionFetch"];
  pluginRepoFetcher?: RouterDeps["pluginRepoFetcher"];
  pluginMarketplaceRead?: RouterDeps["pluginMarketplaceRead"];
  cloudAgent: RouterDeps["cloudAgent"];
  paymentWallet: RouterDeps["paymentWallet"];
  codexCatalog: RouterDeps["codexCatalog"];
  executor: ReturnType<typeof createRunExecutor>;
  runtime: AgentRuntime;
  meetingRuntime: AgentRuntime;
  meetings: MeetingService;
  meetingCalendar?: MeetingCalendarService;
  meetingProvider?: { describe: () => { capabilities: { offline?: boolean } } };
  meetingMedia?: { mount: (app: Hono) => void };
  pageRevisions: RouterDeps["pageRevisions"];
  messaging?: MessagingSurface;
  staticTeamChatProviders: string[];
  messagingInstallations?: RouterDeps["messagingInstallations"];
  messagingDelivery?: RouterDeps["messagingDelivery"];
  teamChat?: Parameters<typeof startMessagingRuntime>[0]["teamChat"];
  memory: RouterDeps["memory"];
  memoryProviders: RouterDeps["memoryProviders"];
  home: RouterDeps["home"];
  artifacts: RouterDeps["artifacts"];
  events: ThreadEvents;
  boardEvents: RouterDeps["boardEvents"];
  ticketChanges: RouterDeps["ticketChanges"];
  oauthLogins: RouterDeps["oauthLogins"];
  modelCreditsEnabled: boolean;
}

export interface HttpMountResult {
  app: Hono;
  inFlight: ReturnType<typeof trackInFlightRequests>;
  messagingRuntime?: Awaited<ReturnType<typeof startMessagingRuntime>>;
}

/**
 * Everything an HTTP request meets: middleware, the RPC handler and every route this process
 * serves. The caller hands over services that already exist, so nothing is built here but the
 * request pipeline itself.
 */
export async function mountHttp(input: HttpMountInput): Promise<HttpMountResult> {
  const {
    logger,
    env,
    prisma,
    realtime,
    secrets,
    secretBroker,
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
    staticTeamChatProviders,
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
  } = input;
  const { mcpOAuth, mcp, secondaryConnector, integrationSettings, stack, userCloudAgents } =
    connectors;
  const attachmentScanner = await loadAttachmentScanner();
  const router = createRouter({
    pageRevisions,
    meetings,
    meetingCalendar,
    meetingAnswers: createMeetingAnswers({
      prisma,
      runtime: meetingRuntime,
      resolveModel: executor.resolveModel,
      offline: meetingProvider?.describe().capabilities.offline === true,
      billingEnabled: modelCreditsEnabled,
    }),
    speechSummary:
      env.voiceSummaryMinChars === undefined
        ? undefined
        : {
            minChars: env.voiceSummaryMinChars,
            summarize: createSpeechSummarizer({
              prisma,
              runtime,
              resolveModel: executor.resolveModel,
            }),
          },
    analytics,
    pluginRepoFetcher,
    pluginMarketplaceRead,
    cloudAgent,
    userCloudAgents,
    userDevices,
    paymentWallet,
    codexCatalog,
    prisma,
    notifications,
    pushTokens,
    workActivities,
    events,
    ticketChanges,
    boardEvents,
    auth,
    jobs,
    sandbox,
    memory,
    memoryProviders,
    home,
    secrets,
    oauthLogins,
    integrationSettings,
    mcpOAuth,
    mcp,
    connectors: stack.connector,
    remoteConnectors,
    modelConnectionFetch,
    // The scripted runtime never calls a provider, so neither does its connect.
    modelConnectionCheck: env.agentRuntime === "pi" ? verifyModelServesAgents : undefined,
    artifacts,
    attachmentScanner,
    email,
    onEmailError,
    dataDir: env.dataDir,
    billing,
    messagingInstallations,
    messagingDelivery,
    teamChatResume:
      messaging && teamChat
        ? {
            installedProvider: messagingInstallations?.provider.provider,
            staticBotId: env.teamChatBotId,
            staticProviders: staticTeamChatProviders,
            directProviders: messaging
              .platforms()
              .filter(({ capabilities }) => capabilities.direct)
              .map(({ provider }) => provider),
          }
        : undefined,
    messaging: {
      enabled: Boolean(messaging),
      providers: messaging?.platforms().map((platform) => platform.provider) ?? [],
      get addresses() {
        return messagingAddresses(messaging?.platforms() ?? []);
      },
      resolveAddresses: messaging?.resolveAddresses?.bind(messaging),
      verifyConnection: messaging?.verifyConnection?.bind(messaging),
      openSignup: env.messagingOpenSignup,
    },
    env: {
      inboundEmailDomain: env.inboundEmail?.domain,
      deploymentLabs: env.deploymentLabs,
      deploymentVoice: env.deploymentVoice,
      phoneCallsEnabled: env.phoneCallsEnabled,
      phoneCallRingSeconds: env.phoneCallRingSeconds,
      navLinks: env.navLinks,
      adminEmails: env.adminEmails,
      maxUploadSizeBytes: env.maxUploadSizeBytes,
      maxAttachmentsPerMessage: env.maxAttachmentsPerMessage,
      agentRuntime: env.agentRuntime,
      defaultProvider: env.defaultProvider,
      defaultModel: env.defaultModel,
      teamChatJudgeProvider: env.teamChatJudgeProvider,
      teamChatJudgeModel: env.teamChatJudgeModel,
      deploymentModelConfigured: env.deploymentModelConfigured,
      deploymentModelHostCredentials: env.deploymentModelHostCredentials,
      webOrigin: env.webOrigin,
      privacyPolicyUrl: env.privacyPolicyUrl,
      screenProxySecret: env.screenProxySecret,
      invitationRecipientKey: createHmac("sha256", env.authSecret)
        .update("organization-invitation-recipient")
        .digest("hex"),
      sandboxProvider: env.sandboxProvider,
      gitSha: env.gitSha,
      integrationsCatalogUrl: env.integrationsCatalogUrl,
      mcpAllowPrivateEndpoint: env.mcpAllowPrivateEndpoint,
      mcpCircuitBreakerEnabled: Boolean(env.connectorRequestLimits?.circuitBreaker),
      desktopHostChoiceEnabled: Boolean(env.desktopStackToken),
      localAgentCliEnabled: env.localAgentCliEnabled,
      computerSettingsEnabled: env.computerSettingsEnabled,
      mcpStdioEnabled: env.mcpStdioEnabled,
      mcpStdioAllowedCommands: env.mcpStdioAllowedCommands,
    },
  });
  const rpc = new RPCHandler(router, {
    clientInterceptors: [onError((error, { path, signal }) => handleRpcError(error, path, signal))],
  });
  const app = new Hono();
  app.onError(handleHttpError);
  const inFlight = trackInFlightRequests();
  app.use("*", inFlight.middleware);
  app.use("*", requestLogging(logger));
  app.use("*", clientIpMiddleware(clientIp, env.clientIpHeader));
  app.use(
    "*",
    cors({
      origin: (origin, c) => {
        // Anyone may submit a plugin from any site; the endpoint reads no cookies.
        if (c.req.path === PLUGIN_SUBMISSIONS_PATH) return "*";
        if (!origin) return env.webOrigin;
        return isTrustedOrigin(origin, env) ? origin : "";
      },
      credentials: true,
      exposeHeaders: [SERVER_BUILD_HEADER, "x-voice-id"],
    }),
  );
  // Reading a session here can renew it. The browser must get the renewed cookie too,
  // or it keeps the one from sign-in and is signed out when that one expires.
  const renewedSessionCookies = new WeakMap<Request, string[]>();
  const readSession = async (request: Request, disableRefresh = false) => {
    const { headers, response } = await auth.api.getSession({
      headers: request.headers,
      returnHeaders: true,
      query: { disableRefresh },
    });
    // A native client signs in with a bearer token and keeps no cookie.
    const incomingCookieNames = new Set(
      (request.headers.get("cookie") ?? "").split(";").map((cookie) => cookie.trim().split("=")[0]),
    );
    const cookies = headers
      .getSetCookie()
      .filter((cookie) => incomingCookieNames.has(cookie.split("=")[0]));
    if (cookies.length > 0) renewedSessionCookies.set(request, cookies);
    return response;
  };
  app.use("*", async (c, next) => {
    const request = c.req.raw;
    await next();
    for (const cookie of renewedSessionCookies.get(request) ??
      renewedSessionCookies.get(c.req.raw) ??
      []) {
      c.header("set-cookie", cookie, { append: true });
    }
  });
  // Session and account replies must never be stored by a client or an HTTP cache.
  for (const path of ["/api/auth/*", "/rpc/*"]) {
    app.use(path, async (c, next) => {
      await next();
      c.header("cache-control", "no-store");
    });
  }
  app.get("/api/auth/capabilities", (c) => {
    const registrationOpen = env.desktopStackToken
      ? auth.registrationOpen(c.req.raw.headers)
      : undefined;
    return c.json({
      sso: env.oidc
        ? { name: env.oidc.name, availability: auth.ssoAvailability() ?? "checking" }
        : null,
      providers: publicSignInProviders(env.social, env.oidc),
      passwordAuth: env.passwordAuth !== false,
      passwordReset: env.passwordAuth !== false && Boolean(email),
      resetUrl:
        env.passwordAuth !== false && email ? new URL("/reset-password", env.webOrigin).href : null,
      emailCode: auth.emailCodeSignIn,
      registrationOpen,
      billing: Boolean(billing),
      passkeyRpId: auth.passkeyRpId,
      nativePasskeys: nativePasskeys(env, auth.passkeyRpId),
      crispWebsiteId: billing ? (env.crispWebsiteId ?? null) : null,
      demoAccount: env.demoAccount ?? null,
    } satisfies AuthCapabilities);
  });
  mountAppAssociation(app, env);
  if (localEmailEmulator && env.nodeEnv === "development") {
    app.get(
      "/api/dev/emails",
      () =>
        new Response(JSON.stringify(localEmailEmulator.sent), {
          headers: { "cache-control": "no-store", "content-type": "application/json" },
        }),
    );
  }
  app.route(
    "/",
    monitoringRoutes(
      env.browserMonitoring,
      fetch,
      async (request) => (await readSession(request))?.user.id,
    ),
  );
  app.route("/", cspReportRoutes(requestClientIp));
  app.route(
    "/",
    pluginSubmissionRoutes({
      prisma,
      email,
      adminEmails: env.adminEmails,
      webOrigin: env.webOrigin,
      clientIp: requestClientIp,
      onEmailError,
    }),
  );
  app.route("/", marketingEmailRoutes(prisma, env.authSecret));
  if (secretBroker) {
    mountSecretBrokerRoute(app, {
      broker: secretBroker,
      token: input.secretBrokerToken,
      remote: remoteConnectors,
    });
  }
  mountApiRequestBodyLimits(app);
  mountScreenTarget(app, prisma, env.screenProxySecret);
  mountScriptAssets(app);
  mountSharedPages(app, prisma, requestClientIp);
  const auditAuthResponse = createAuthResponseAudit();
  for (const [path, reason] of SYSTEM_CONTEXT_PATHS) {
    app.use(path, (_c, next) => runAsSystem(reason, next));
  }
  if (directory) {
    app.on(["GET", "POST", "PUT", "PATCH", "DELETE"], "/api/auth/scim/v2/*", async (c) => {
      const changes: DirectoryAccountChange[] = [];
      const response = await directoryChanges.run(changes, () =>
        withAuthLibraryFailures(() =>
          directory.handler(withClientIp(c.req.raw, requestClientIp(c))),
        ),
      );
      // A retried write reports an account again; the last report per account stands.
      const latest = new Map(changes.map((change) => [change.userId, change]));
      let unfinished = false;
      for (const change of latest.values())
        await settleDirectoryChange(
          {
            prisma,
            pushTokens,
            devices: deviceSessions,
            events,
            meetingCalendar,
            afterDeparture: (actor, departure) =>
              afterSpaceDeparture(
                { prisma, sandbox, jobs, events, meetings, meetingCalendar },
                actor,
                departure,
              ),
          },
          change,
        ).catch((error) => {
          unfinished = true;
          // Sign-in and runs are already refused. A retried update finishes the rest; after a
          // delete, the operator's `account-status.js deactivate` does.
          getLogger().error("directory.account_change.unfinished", error, {
            "user.id": change.userId,
          });
        });
      if (unfinished) {
        // The directory change committed. Failing the request makes the provider retry it.
        return c.json(
          {
            schemas: ["urn:ietf:params:scim:api:messages:2.0:Error"],
            status: "500",
            detail: "Could not finish the change; retry it",
          },
          500,
          { "content-type": "application/scim+json" },
        );
      }
      return response;
    });
  }
  app.on(["GET", "POST"], "/api/auth/*", async (c) => {
    const path = new URL(c.req.url).pathname.replace("/api/auth", "");
    if (isBlockedAuthPath(path)) {
      return c.json({ error: "Not available in version 1" }, 404);
    }
    const ip = requestClientIp(c);
    const response = await withAuthLibraryFailures(() =>
      auth.handler(withClientIp(emptyAuthBodyAsJson(c.req.raw), ip)),
    );
    await auditAuthResponse(path, ip, response);
    return response;
  });
  mountLocalComputerHost(app, {
    token: env.desktopStackToken,
    sandboxProvider: env.sandboxProvider,
    prisma,
  });
  const requestSession = async (request: Request, disableRefresh = false) => {
    // The bearer plugin turns a signed `Authorization: Bearer` into the session cookie.
    const session = await readSession(request, disableRefresh);
    if (!session?.user) return null;
    const resolved = await workspaceFromMembership(
      resolveWorkspace(
        prisma,
        session.user,
        request.headers.get("x-ella-space-id"),
        session.session,
      ),
    );
    return resolved && { ...resolved, sessionId: session.session.id };
  };
  const sessionActor = async (request: Request) => (await requestSession(request))?.actor ?? null;
  if (userDeviceHub && userDevices) {
    mountUserDeviceRoutes(app, {
      prisma,
      hub: userDeviceHub,
      devices: userDevices,
      forwardSecret: userDeviceSecret,
      session: async (request) => {
        const found = await readSession(request);
        return found ? { userId: found.user.id, sessionId: found.session.id } : null;
      },
      trustedOrigin: (origin) => isTrustedOrigin(origin, env),
    });
  }
  if (messagingInstallations) {
    // Slack's registered redirect; the signed-in app finishes it so only the installer can.
    app.get("/api/v1/messaging/install/slack/callback", (c) => {
      const target = new URL("/messaging/slack/callback", env.webOrigin);
      target.search = new URL(c.req.url).search;
      return c.redirect(target.toString());
    });
  }
  app.use(
    "/rpc/*",
    clientBuildMiddleware({
      webBuild: readDeployedWebBuild(),
      minimums: env.minimumClientBuilds ?? {},
    }),
  );
  const limitRpcBody = rpcBodyLimit(env.maxUploadSizeBytes);
  app.use("/rpc/*", async (c, next) => {
    const session = await requestSession(c.req.raw);
    const actor = session?.actor ?? null;
    const tooLarge = await limitRpcBody(c, actor !== null);
    if (tooLarge) return tooLarge;
    if (actor) {
      enrichLogContext({ "user.id": actor.userId, "space.id": actor.spaceId });
    }
    const { matched, response } = await rpc.handle(c.req.raw, {
      prefix: "/rpc",
      context: {
        actor,
        workspace: session?.workspace ?? null,
        sessionId: session?.sessionId,
        nativeSessionId:
          c.req.header("origin") === "ella://" &&
          c.req.header("authorization")?.startsWith("Bearer ")
            ? session?.sessionId
            : undefined,
        signal: c.req.raw.signal,
        // Same user in the same space, so leaving the space also ends a stream.
        // A database failure rejects this check; only a missing membership is unauthorized.
        stillAuthorized: async () => {
          const current = (await requestSession(c.req.raw, true))?.actor;
          return Boolean(
            actor && current?.userId === actor.userId && current.spaceId === actor.spaceId,
          );
        },
      },
    });
    if (!matched) return next();
    const reply = c.newResponse(response.body, response);
    if (requestHitDatabaseOutage())
      reply.headers.set("Retry-After", String(DATABASE_RETRY_AFTER_SECONDS));
    // A signed-in request that went through reached the database, so any outage is over.
    else if (actor && reply.status < 500) databaseOutage.succeeded();
    return reply;
  });
  mountAccountExportRoute(app, { prisma, auth, artifacts, home });
  mountAuditExportRoute(app, { prisma, sessionActor });
  mountVoiceHttpRoutes(app, { prisma, secrets, env }, async (c) => {
    const actor = await sessionActor(c.req.raw);
    if (actor) enrichLogContext({ "user.id": actor.userId, "space.id": actor.spaceId });
    return actor;
  });
  mountAccountImportRoute(
    app,
    {
      prisma,
      sandbox,
      home,
      jobs,
      memoryProviders,
      artifacts,
      dataDir: env.dataDir,
      messagingInstallations,
      maxArtifactBytes: env.maxUploadSizeBytes,
    },
    sessionActor,
  );
  if (meetingProvider) mountMeetingWebhook(app, meetings);
  meetingMedia?.mount(app);
  if (meetingCalendar) mountMeetingCalendarHttp(app, meetingCalendar, sessionActor);
  // The widget is a channel of its own: it runs wherever the API does, not only beside a
  // configured chat platform.
  mountMessagingWidgetRoutes(app, {
    widget: createWidgetIntake({ prisma, events, jobs, realtime }),
  });
  mountWebhookHttpRoutes(app, {
    prisma,
    secrets,
    events,
    jobs,
    deploymentLabs: env.deploymentLabs,
  });
  if (env.inboundEmail) {
    mountEmailInboundRoute(app, {
      prisma,
      events,
      jobs,
      ...env.inboundEmail,
      storeAttachment: ({ spaceId, userId, ...input }) =>
        storeInboundAttachment(
          {
            prisma,
            artifacts,
            maxUploadSizeBytes: env.maxUploadSizeBytes,
            scanner: attachmentScanner,
          },
          { spaceId, userId },
          input,
        ),
    });
  }
  if (billing && billingProvider) {
    mountBillingRoutes(app, {
      billing,
      provider: billingProvider,
      webOrigin: env.webOrigin,
      authenticate: sessionActor,
    });
  }
  const messagingRuntime =
    messaging && messagingDelivery && teamChat
      ? await startMessagingRuntime({
          app,
          prisma,
          events,
          jobs,
          sandbox,
          secrets,
          artifacts,
          env,
          scanner: attachmentScanner,
          messaging,
          messagingInstallations,
          delivery: messagingDelivery,
          teamChat,
        })
      : undefined;

  app.route(
    "/",
    healthRoutes(
      () => ({
        runtime: env.agentRuntime,
        sandbox: env.sandboxProvider,
        integrations: [stack.primaryConnector, secondaryConnector].flatMap((provider) =>
          provider ? [provider.describe().id] : [],
        ),
        messaging: Boolean(messaging),
        email: email?.describe().id ?? null,
        billing: billingProvider?.describe().id ?? null,
        jobs: jobKind,
        realtime: realtime.describe().id,
        secrets: secrets.describe(),
        degraded: secrets.describe().capabilities.degraded ?? false,
        revision: env.gitSha ?? null,
      }),
      // The statement timeout ends a stuck probe on the server too, freeing its connection.
      () =>
        prisma.$transaction([
          prisma.$executeRaw`SET LOCAL statement_timeout = 1500`,
          prisma.$queryRaw`SELECT 1`,
        ]),
    ),
  );

  return { app, inFlight, messagingRuntime };
}

/**
 * Some clients POST auth actions with an empty body (older phone sign-out, the web deletion code);
 * Better Auth rejects that before the endpoint runs.
 */
function emptyAuthBodyAsJson(request: Request) {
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
