import { randomUUID } from "node:crypto";
import {
  authorizeOrganizationIntegrationTool,
  createConnectorRuntime,
  EncryptedSecretStore,
  InMemoryJobQueue,
  McpConnector,
  recordMcpServerHealth,
  runRuntimeEnvFromProcess,
} from "@ella/adapters";
import { resolveOrganizationIntegrationGrant } from "@ella/core";
import { deferred } from "@ella/core/test-async";
import type { PrismaClient } from "@ella/db";
import {
  asSystem,
  assignOrganizationIntegrationMcpBot,
  beginOrganizationIntegrationCredential,
  completeOrganizationIntegrationCredential,
  configureOrganizationIntegrationMcpServer,
  createDb,
  createOrganizationIntegration,
  createOrganizationIntegrationGrant,
  createThreadEvents,
  getOrganizationIntegrationHealth,
  integrationGrantsFor,
  LeaseLostError,
  listOrganizationIntegrationMcpServers,
  mcpHttpRateLimitStore,
  mcpServerCircuitStore,
  publishOrganizationIntegration,
  readMcpRuntimeHealth,
  removeOrganizationIntegrationGrant,
  removeOrganizationIntegrationMcpServer,
  reserveConnectorRequest,
  revokeOrganizationIntegrationCredential,
  runAsSystem,
  runAsTenant,
  unassignOrganizationIntegrationMcpBot,
  updateOrganizationIntegration,
  updateOrganizationIntegrationMcpServer,
  withLease,
} from "@ella/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const enabled = process.env.VERIFY_DATABASE === "1" && Boolean(process.env.DATABASE_URL);

describe.skipIf(!enabled)("organization MCP sharing (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  const organizationIds: string[] = [];
  const userIds: string[] = [];

  interface Workspace {
    organizationId: string;
    spaceId: string;
    userId: string;
    memberId: string;
    roleId: string;
  }

  async function workspace(kind: "enterprise" | "personal"): Promise<Workspace> {
    const owner = asSystem(prisma);
    const organizationId = randomUUID();
    const userId = randomUUID();
    const spaceId = randomUUID();
    const memberId = randomUUID();
    organizationIds.push(organizationId);
    userIds.push(userId);
    await owner.user.create({
      data: { id: userId, name: "MCP owner", email: `${userId}@example.test` },
    });
    await owner.organization.create({
      data: { id: organizationId, name: "MCP", slug: organizationId, kind, createdAt: new Date() },
    });
    await owner.member.create({
      data: { id: memberId, organizationId, userId, role: "owner", createdAt: new Date() },
    });
    await owner.space.create({
      data: {
        id: spaceId,
        organizationId,
        name: "MCP",
        isDefault: true,
        createdByUserId: userId,
      },
    });
    // The member exists before its default space, so the trigger added nothing.
    await owner.spaceMember.create({
      data: {
        id: randomUUID(),
        spaceId,
        organizationId,
        userId,
        role: "owner",
        createdAt: new Date(),
      },
    });
    const role = await owner.authorizationRole.create({
      data: { organizationId, key: "owner", name: "owner", kind: "system" },
    });
    await owner.authorizationRolePermission.create({
      data: { roleId: role.id, permissionKey: "organization:manage", scope: "organization" },
    });
    return { organizationId, spaceId, userId, memberId, roleId: role.id };
  }

  async function addMember(organization: Workspace): Promise<Workspace> {
    const owner = asSystem(prisma);
    const userId = randomUUID();
    const memberId = randomUUID();
    userIds.push(userId);
    await owner.user.create({
      data: { id: userId, name: "MCP member", email: `${userId}@example.test` },
    });
    await owner.member.create({
      data: {
        id: memberId,
        organizationId: organization.organizationId,
        userId,
        role: "member",
        createdAt: new Date(),
      },
    });
    // The member trigger adds the member to the organization's default space.
    return {
      organizationId: organization.organizationId,
      spaceId: organization.spaceId,
      userId,
      memberId,
      roleId: organization.roleId,
    };
  }

  function integration(actor: Workspace, kind: "mcp" | "openapi" = "mcp") {
    return runAsTenant(actor, () =>
      createOrganizationIntegration(prisma, actor, {
        organizationId: actor.organizationId,
        kind,
        catalogKey: kind === "mcp" ? "remote-mcp" : "custom-openapi",
        providerIdentity: kind === "mcp" ? "mcp.sharing.example.test" : "api.sharing.example.test",
        name: kind === "mcp" ? "Shared MCP" : "Shared API",
      }),
    );
  }

  function connect(actor: Workspace, integrationId: string) {
    return runAsTenant(actor, () =>
      updateOrganizationIntegration(prisma, actor, {
        organizationId: actor.organizationId,
        id: integrationId,
        status: "connected",
      }),
    );
  }

  function configure(
    actor: Workspace,
    integrationId: string,
    overrides: Partial<{ endpoint: string; name: string }> = {},
  ) {
    return runAsTenant(actor, () =>
      configureOrganizationIntegrationMcpServer(prisma, actor, {
        organizationId: actor.organizationId,
        integrationId,
        transport: "streamable_http",
        endpoint: overrides.endpoint ?? "https://mcp.sharing.example.test/rpc",
        enabled: true,
        ...(overrides.name ? { name: overrides.name } : {}),
      }),
    );
  }

  beforeAll(() => {
    db = createDb(process.env.DATABASE_URL!);
    prisma = db.prisma;
  });

  afterAll(async () => {
    if (!prisma) return;
    await runAsSystem("mcp sharing fixture cleanup", async () => {
      const owner = asSystem(prisma);
      await owner.organization.deleteMany({ where: { id: { in: organizationIds } } });
      await owner.user.deleteMany({ where: { id: { in: userIds } } });
    });
    await prisma.$disconnect();
    await db.pool.end();
  });

  it("configures one shared server per integration and audits every change", async () => {
    const owner = await workspace("enterprise");
    const resource = await integration(owner);

    const created = await configure(owner, resource.id);
    expect(created).toMatchObject({
      organizationId: owner.organizationId,
      integrationId: resource.id,
      name: "Shared MCP",
      transport: "streamable_http",
      endpoint: "https://mcp.sharing.example.test/rpc",
      enabled: true,
      revision: 1,
      assignments: [],
    });

    const row = await asSystem(prisma).mcpServer.findFirst({
      where: { integrationId: resource.id },
    });
    expect(row).toMatchObject({ secretId: null, enabled: true, spaceId: owner.spaceId });
    expect(row?.slug).toBe(`org-${resource.id}`);

    const reconfigured = await configure(owner, resource.id, { name: "Renamed" });
    expect(reconfigured.id).toBe(created.id);
    expect(reconfigured.name).toBe("Renamed");
    expect(reconfigured.revision).toBe(2);

    const updated = await runAsTenant(owner, () =>
      updateOrganizationIntegrationMcpServer(prisma, owner, {
        organizationId: owner.organizationId,
        integrationId: resource.id,
        endpoint: "https://mcp2.sharing.example.test/rpc",
      }),
    );
    expect(updated.endpoint).toBe("https://mcp2.sharing.example.test/rpc");
    expect(updated.revision).toBe(3);

    await expect(
      runAsTenant(owner, () => listOrganizationIntegrationMcpServers(prisma, owner)),
    ).resolves.toMatchObject([{ id: created.id, revision: 3 }]);

    // A shared server never gains a personal secret.
    const secret = await asSystem(prisma).secret.create({
      data: {
        id: randomUUID(),
        userId: owner.userId,
        spaceId: null,
        kind: "mcp",
        ciphertext: "sealed",
      },
    });
    await expect(
      asSystem(prisma).mcpServer.update({
        where: { id: created.id },
        data: { secretId: secret.id },
      }),
    ).rejects.toThrow();

    await runAsTenant(owner, () =>
      removeOrganizationIntegrationMcpServer(prisma, owner, {
        organizationId: owner.organizationId,
        integrationId: resource.id,
      }),
    );
    await expect(
      asSystem(prisma).mcpServer.findFirst({ where: { integrationId: resource.id } }),
    ).resolves.toBeNull();

    const audit = await asSystem(prisma).auditEvent.findMany({
      where: {
        organizationId: owner.organizationId,
        targetType: "organization_integration_mcp_server",
      },
      orderBy: { createdAt: "asc" },
    });
    expect(audit.map((event) => event.action)).toEqual([
      "organization.integration.mcp.configured",
      "organization.integration.mcp.configured",
      "organization.integration.mcp.updated",
      "organization.integration.mcp.removed",
    ]);
  });

  it("classifies probe and credential health while keeping history for the current endpoint", async () => {
    const owner = await workspace("enterprise");
    const resource = await integration(owner);
    const server = await configure(owner, resource.id);
    const input = { organizationId: owner.organizationId, integrationId: resource.id, hours: 24 };
    const readHealth = () =>
      runAsTenant(owner, () => getOrganizationIntegrationHealth(prisma, owner, input));
    const context = {
      ...owner,
      operationId: "fixture-health-check",
      traceId: "fixture-health-check",
      signal: new AbortController().signal,
    };
    const secrets = new EncryptedSecretStore("fixture-health-encryption");
    const credential = await runAsTenant(owner, () =>
      beginOrganizationIntegrationCredential(prisma, owner, {
        organizationId: owner.organizationId,
        integrationId: resource.id,
        credentialType: "api_key",
      }),
    );
    const sealed = await secrets.put("fixture-probe-bearer", context, { recordId: credential.id });
    await runAsTenant(owner, () =>
      completeOrganizationIntegrationCredential(prisma, owner, {
        organizationId: owner.organizationId,
        integrationId: resource.id,
        credentialId: credential.id,
        ciphertext: sealed.ref,
      }),
    );
    await runAsTenant(owner, () =>
      publishOrganizationIntegration(prisma, owner, {
        organizationId: owner.organizationId,
        id: resource.id,
      }),
    );
    let responseStatus = 200;
    const upstreamBody = "fixture-private-upstream-health-details";
    const network = {
      resolveHostname: async () => [{ address: "203.0.113.10", family: 4 }],
      fetch: async (url: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(url, init);
        if (request.method !== "POST") return new Response(null, { status: 405 });
        if (responseStatus !== 200) {
          return new Response(upstreamBody, {
            status: responseStatus,
            headers: responseStatus === 429 ? { "Retry-After": "120" } : undefined,
          });
        }
        const call = await request.json();
        if (call.method === "initialize") {
          return Response.json({
            jsonrpc: "2.0",
            id: call.id,
            result: {
              protocolVersion: "2025-11-25",
              capabilities: { tools: {} },
              serverInfo: { name: "health-fixture", version: "1" },
            },
          });
        }
        if (call.method === "tools/list") {
          return Response.json({
            jsonrpc: "2.0",
            id: call.id,
            result: { tools: [{ name: "read", inputSchema: { type: "object" } }] },
          });
        }
        return new Response(null, { status: 202 });
      },
    };
    const connector = new McpConnector(prisma, secrets, {
      network,
      httpRateLimitStore: mcpHttpRateLimitStore(prisma),
    });
    const probe = (worker = connector, database = prisma) =>
      runAsTenant(owner, async () => {
        const row = await database.mcpServer.findFirstOrThrow({ where: { id: server.id } });
        return worker.probe(row, context);
      });

    try {
      const connected = await probe();
      expect(connected.status, connected.message ?? undefined).toBe("ok");
      expect(connected.toolCount).toBe(1);
      const successful = await readHealth();
      const checkedAt = successful.mcpHealth?.checkedAt;
      expect(checkedAt).toEqual(expect.any(String));
      expect(successful.condition).toBe("healthy");
      expect(successful.mcpHealth).toMatchObject({
        status: "ok",
        condition: "healthy",
        lastSuccessAt: checkedAt,
      });

      for (const [status, condition] of [
        [400, "degraded"],
        [401, "auth_required"],
        [503, "unavailable"],
        [429, "rate_limited"],
      ] as const) {
        responseStatus = status;
        await expect(probe()).resolves.toMatchObject({ status: "error" });
        const failed = await readHealth();
        expect(failed.condition).toBe(condition);
        expect(failed.mcpHealth).toMatchObject({
          status: "error",
          condition,
          lastSuccessAt: checkedAt,
        });
        expect(failed.mcpHealth?.message).not.toContain(upstreamBody);
      }
    } finally {
      await connector.close();
    }

    responseStatus = 200;
    const nextDb = createDb(process.env.DATABASE_URL!);
    let requestCount = 0;
    const nextConnector = new McpConnector(nextDb.prisma, secrets, {
      httpRateLimitStore: mcpHttpRateLimitStore(nextDb.prisma),
      network: {
        ...network,
        fetch: (url, init) => {
          requestCount += 1;
          return network.fetch(url, init);
        },
      },
    });
    try {
      await expect(probe(nextConnector, nextDb.prisma)).resolves.toMatchObject({
        status: "error",
        issue: "rate_limited",
      });
      expect(requestCount).toBe(0);
    } finally {
      await nextConnector.close();
      await nextDb.prisma.$disconnect();
      await nextDb.pool.end();
    }

    await asSystem(prisma).mcpServerHttpCooldown.update({
      where: { serverId: server.id },
      data: { retryUntil: new Date(0) },
    });
    responseStatus = 503;
    const changed = deferred<string>();
    const live = createConnectorRuntime(
      runRuntimeEnvFromProcess({
        NODE_ENV: "test",
        INTEGRATION_REQUEST_LIMITS: JSON.stringify({
          circuitBreaker: { failureThreshold: 1, openSeconds: 60 },
        }),
      }),
      {
        prisma,
        secrets,
        events: {
          ...createThreadEvents(prisma),
          publishOrganizationChange: async (id) => changed.resolve(id),
        },
        jobs: new InMemoryJobQueue(),
      },
      { network },
    );
    try {
      await expect(probe(live.mcp)).resolves.toMatchObject({ issue: "unavailable" });
      await expect(changed.promise).resolves.toBe(owner.organizationId);
      await expect(readHealth()).resolves.toMatchObject({
        mcpHealth: { circuit: "open", condition: "unavailable", retryAt: expect.any(String) },
      });
    } finally {
      await live.mcp.close();
    }

    await runAsTenant(owner, () =>
      updateOrganizationIntegrationMcpServer(prisma, owner, {
        organizationId: owner.organizationId,
        integrationId: resource.id,
        endpoint: "https://new.mcp.sharing.example.test/rpc",
      }),
    );
    await runAsTenant(owner, () =>
      recordMcpServerHealth(prisma, server.id, { status: "ok", toolCount: 3 }, server.revision),
    );
    await expect(readHealth()).resolves.toMatchObject({
      condition: "unknown",
      mcpHealth: { status: "unknown", condition: "unknown", lastSuccessAt: null },
      lastProbeAt: null,
    });

    await asSystem(prisma).organizationIntegrationCredential.update({
      where: { id: credential.id },
      data: { expiresAt: new Date(0) },
    });
    await expect(readHealth()).resolves.toMatchObject({ condition: "auth_required" });

    await runAsTenant(owner, () =>
      revokeOrganizationIntegrationCredential(prisma, owner, {
        organizationId: owner.organizationId,
        integrationId: resource.id,
        credentialId: credential.id,
      }),
    );
    await expect(readHealth()).resolves.toMatchObject({ condition: "revoked" });
  });

  it("isolates a connection cooldown and preserves its longest deadline", async () => {
    const owner = await workspace("enterprise");
    const member = await addMember(owner);
    const outsider = await workspace("enterprise");
    const resource = await integration(owner);
    const server = await configure(owner, resource.id);
    const otherResource = await integration(outsider);
    const otherServer = await configure(outsider, otherResource.id);
    const primary = mcpHttpRateLimitStore(prisma);
    const peerDb = createDb(process.env.DATABASE_URL!);
    const peer = mcpHttpRateLimitStore(peerDb.prisma);
    const now = Date.now();

    try {
      await Promise.all([
        runAsTenant(owner, () => primary.extend(server, now + 120_000)),
        runAsTenant(member, () => peer.extend(server, now + 60_000)),
      ]);
      await expect(runAsTenant(member, () => peer.get(server))).resolves.toBe(now + 120_000);
      await expect(runAsTenant(outsider, () => peer.get(server))).resolves.toBeUndefined();
      await runAsTenant(outsider, () => peer.extend(server, now + 180_000));
      await expect(runAsTenant(outsider, () => peer.get(otherServer))).resolves.toBeUndefined();
      await expect(runAsTenant(owner, () => primary.get(server))).resolves.toBe(now + 120_000);

      const updated = await runAsTenant(owner, () =>
        updateOrganizationIntegrationMcpServer(prisma, owner, {
          organizationId: owner.organizationId,
          integrationId: resource.id,
          endpoint: "https://mcp.sharing.example.test/updated",
        }),
      );
      await expect(runAsTenant(member, () => peer.get(updated))).resolves.toBeUndefined();
      await runAsTenant(member, () => peer.extend(updated, now + 30_000));
      await runAsTenant(owner, () => primary.extend(server, now + 240_000));
      await expect(runAsTenant(member, () => peer.get(updated))).resolves.toBe(now + 30_000);
    } finally {
      await peerDb.prisma.$disconnect();
      await peerDb.pool.end();
    }
  });

  it("shares a configured provider request budget across independent runtimes", async () => {
    const firstOwner = await workspace("personal");
    const secondOwner = await workspace("personal");
    const personalServer = (owner: Workspace, slug: string) =>
      asSystem(prisma).mcpServer.create({
        data: {
          userId: owner.userId,
          spaceId: owner.spaceId,
          name: slug,
          slug,
          transport: "streamable-http",
          endpoint: "https://mcp.sharing.example.test/rpc",
        },
      });
    const first = await personalServer(firstOwner, "first");
    const second = await personalServer(secondOwner, "second");
    const independent = await personalServer(secondOwner, "independent");
    const config = runRuntimeEnvFromProcess({
      NODE_ENV: "test",
      INTEGRATION_REQUEST_LIMITS: JSON.stringify({
        providerGroups: [
          {
            id: "fixture-shared-account",
            connectionIds: [first.id, second.id],
            limit: 1,
            windowSeconds: 60,
          },
        ],
        organization: { limit: 1, windowSeconds: 60 },
        connection: { limit: 2, windowSeconds: 60 },
      }),
    });
    let requests = 0;
    const network = {
      resolveHostname: async () => [{ address: "203.0.113.10", family: 4 }],
      fetch: async () => {
        requests += 1;
        return new Response(null, { status: 503 });
      },
    };
    const secrets = new EncryptedSecretStore("fixture-quota-encryption");
    const peer = createDb(process.env.DATABASE_URL!);
    const runtime = (database: typeof db) =>
      createConnectorRuntime(
        config,
        {
          prisma: database.prisma,
          secrets,
          events: createThreadEvents(database.prisma),
          jobs: new InMemoryJobQueue(),
        },
        { network },
      );
    const api = runtime(db);
    const worker = runtime(peer);
    try {
      await expect(
        runAsTenant(firstOwner, () => api.mcp.probe(first, firstOwner)),
      ).resolves.toMatchObject({
        issue: "unavailable",
      });
      expect(requests).toBe(1);
      await expect(
        runAsTenant(secondOwner, () => worker.mcp.probe(second, secondOwner)),
      ).resolves.toMatchObject({
        issue: "rate_limited",
      });
      expect(requests).toBe(1);
      await expect(
        runAsTenant(secondOwner, () => worker.mcp.probe(independent, secondOwner)),
      ).resolves.toMatchObject({ issue: "unavailable" });
      expect(requests).toBe(2);
      await expect(
        runAsTenant(secondOwner, () => worker.mcp.probe(independent, secondOwner)),
      ).resolves.toMatchObject({ issue: "rate_limited" });
      expect(requests).toBe(2);
    } finally {
      await Promise.all([api.mcp.close(), worker.mcp.close()]);
      await secrets.close();
      await peer.prisma.$disconnect();
      await peer.pool.end();
    }
  });

  it("reserves a connection quota once under concurrency and renews an expired window", async () => {
    const owner = await workspace("personal");
    const key = JSON.stringify(["connection", randomUUID()]);
    const quota = { key, limit: 1, windowSeconds: 60 };
    const orgKey = JSON.stringify(["organization", owner.organizationId]);
    const organization = { key: orgKey, limit: 3, windowSeconds: 60 };
    const peer = createDb(process.env.DATABASE_URL!);
    try {
      const results = await Promise.all([
        runAsTenant(owner, () => reserveConnectorRequest(prisma, [quota, organization])),
        runAsTenant(owner, () => reserveConnectorRequest(peer.prisma, [organization, quota])),
      ]);
      expect(results).toEqual(expect.arrayContaining([undefined, expect.any(Number)]));
      const window = await asSystem(prisma).connectorRequestWindow.findUniqueOrThrow({
        where: { key },
      });
      expect(window.used).toBe(1);
      expect(results).toContain(window.expiresAt.getTime());
      await expect(
        asSystem(prisma).connectorRequestWindow.findUnique({ where: { key: orgKey } }),
      ).resolves.toMatchObject({ used: 1 });
      await expect(
        runAsTenant(owner, () => prisma.connectorRequestWindow.findFirst({ where: { key } })),
      ).resolves.toBeNull();

      await asSystem(prisma).connectorRequestWindow.update({
        where: { key },
        data: { expiresAt: new Date(0) },
      });
      await expect(
        runAsTenant(owner, () => reserveConnectorRequest(peer.prisma, [quota, organization])),
      ).resolves.toBeUndefined();
      await expect(
        asSystem(prisma).connectorRequestWindow.findUnique({ where: { key: orgKey } }),
      ).resolves.toMatchObject({ used: 2 });
    } finally {
      await peer.prisma.$disconnect();
      await peer.pool.end();
    }
  });

  it("rejects excess concurrent operations on the same connection and resumes after release", async () => {
    const owner = await workspace("personal");
    const bot = await asSystem(prisma).bot.create({
      data: {
        spaceId: owner.spaceId,
        userId: owner.userId,
        name: "Quota fixture",
        color: "#000000",
      },
    });
    const createServer = (slug: string) =>
      asSystem(prisma).mcpServer.create({
        data: {
          userId: owner.userId,
          spaceId: owner.spaceId,
          name: slug,
          slug,
          transport: "streamable-http",
          allBots: true,
          endpoint: `https://mcp.sharing.example.test/${slug}`,
        },
      });
    const limited = await createServer("limited");
    const independent = await createServer("independent");
    const config = runRuntimeEnvFromProcess({
      NODE_ENV: "test",
      INTEGRATION_REQUEST_LIMITS: JSON.stringify({ maxConcurrentPerConnection: 2 }),
    });
    const bothStarted = deferred();
    const release = deferred();
    let limitedRequests = 0;
    let independentRequests = 0;
    const network = {
      resolveHostname: async () => [{ address: "203.0.113.10", family: 4 }],
      fetch: async (input: RequestInfo | URL) => {
        const request = new Request(input);
        if (new URL(request.url).pathname === "/limited") {
          limitedRequests += 1;
          if (limitedRequests === 2) bothStarted.resolve();
          if (limitedRequests <= 2) await release.promise;
        } else {
          independentRequests += 1;
        }
        return new Response(null, { status: 503 });
      },
    };
    const secrets = new EncryptedSecretStore("fixture-concurrency-encryption");
    const peer = createDb(process.env.DATABASE_URL!);
    const createConnector = (client: PrismaClient) =>
      createConnectorRuntime(
        config,
        {
          prisma: client,
          secrets,
          events: createThreadEvents(client),
          jobs: new InMemoryJobQueue(),
        },
        { network },
      ).mcp;
    const connectors = [
      createConnector(prisma),
      createConnector(peer.prisma),
      createConnector(peer.prisma),
    ] as const;
    const [first, second, third] = connectors;
    const pending = [first, second].map((connector) =>
      runAsTenant(owner, () => connector.probe(limited, owner)),
    );
    try {
      await bothStarted.promise;
      await expect(runAsTenant(owner, () => third.probe(limited, owner))).resolves.toMatchObject({
        issue: "rate_limited",
      });
      const events = await runAsTenant(owner, async () => {
        const observed = [];
        for await (const event of third.execute(
          {
            tool: "mcp__limited__read",
            args: {},
            executionId: "mcp-fixture-busy-test",
            route: { connectorId: "mcp", resourceId: limited.id, toolName: "read" },
          },
          {
            ...owner,
            botId: bot.id,
            operationId: "mcp-fixture-busy-test",
            traceId: "mcp-fixture-busy-test",
            signal: new AbortController().signal,
          },
        ))
          observed.push(event);
        return observed;
      });
      expect(events).toMatchObject([
        { type: "error", failure: { code: "RATE_LIMITED", retryable: true } },
      ]);
      expect(limitedRequests).toBe(2);
      await expect(
        runAsTenant(owner, () => third.probe(independent, owner)),
      ).resolves.toMatchObject({ issue: "unavailable" });
      expect(independentRequests).toBe(1);

      release.resolve();
      await Promise.all(pending);
      await expect(runAsTenant(owner, () => third.probe(limited, owner))).resolves.toMatchObject({
        issue: "unavailable",
      });
      expect(limitedRequests).toBe(3);
    } finally {
      release.resolve();
      await Promise.allSettled(pending);
      await Promise.all(connectors.map((connector) => connector.close()));
      await secrets.close();
      await peer.prisma.$disconnect();
      await peer.pool.end();
    }
  });

  it("opens the shared circuit after upstream failures and allows only one read-only recovery check", async () => {
    const owner = await workspace("personal");
    const outsider = await workspace("personal");
    const bot = await asSystem(prisma).bot.create({
      data: {
        spaceId: owner.spaceId,
        userId: owner.userId,
        name: "Circuit fixture",
        color: "#000000",
      },
    });
    const server = await asSystem(prisma).mcpServer.create({
      data: {
        userId: owner.userId,
        spaceId: owner.spaceId,
        name: "Circuit fixture",
        slug: "circuit-fixture",
        transport: "streamable-http",
        allBots: true,
        endpoint: "https://mcp.sharing.example.test/rpc",
      },
    });
    const config = runRuntimeEnvFromProcess({
      NODE_ENV: "test",
      INTEGRATION_REQUEST_LIMITS: JSON.stringify({
        circuitBreaker: { failureThreshold: 2, openSeconds: 60 },
        connection: { limit: 100, windowSeconds: 60 },
      }),
    });
    const secrets = new EncryptedSecretStore("fixture-circuit-encryption");
    const peer = createDb(process.env.DATABASE_URL!);
    let status = 401;
    let requests = 0;
    const methods: string[] = [];
    let holdRecovery = false;
    let failToolCall = false;
    const recoveryStarted = deferred();
    const releaseRecovery = deferred();
    const runtime = (client: PrismaClient) =>
      createConnectorRuntime(
        config,
        {
          prisma: client,
          secrets,
          events: createThreadEvents(client),
          jobs: new InMemoryJobQueue(),
        },
        {
          network: {
            resolveHostname: async () => [{ address: "203.0.113.10", family: 4 }],
            fetch: async (url, init) => {
              requests += 1;
              if (status !== 200)
                return new Response(null, {
                  status,
                  headers: status === 429 ? { "Retry-After": "0" } : undefined,
                });
              const request = new Request(url, init);
              if (request.method !== "POST") return new Response(null, { status: 405 });
              const frame = await request.json();
              methods.push(frame.method);
              if (frame.method === "initialize" && holdRecovery) {
                holdRecovery = false;
                recoveryStarted.resolve();
                await releaseRecovery.promise;
              }
              switch (frame.method) {
                case "initialize":
                  return Response.json({
                    jsonrpc: "2.0",
                    id: frame.id,
                    result: {
                      protocolVersion: "2025-11-25",
                      capabilities: { tools: {} },
                      serverInfo: { name: "circuit-fixture", version: "1" },
                    },
                  });
                case "tools/list":
                  return Response.json({
                    jsonrpc: "2.0",
                    id: frame.id,
                    result: {
                      tools: [{ name: "read", inputSchema: { type: "object" } }],
                    },
                  });
                case "tools/call":
                  if (failToolCall) return new Response(null, { status: 503 });
                  return Response.json({
                    jsonrpc: "2.0",
                    id: frame.id,
                    result: {
                      content: [{ type: "text", text: "fixture-read" }],
                    },
                  });
                default:
                  return new Response(null, { status: 202 });
              }
            },
          },
        },
      ).mcp;
    const api = runtime(prisma);
    const worker = runtime(peer.prisma);
    const invoke = () =>
      runAsTenant(owner, async () => {
        const observed = [];
        for await (const event of worker.execute(
          {
            tool: "mcp__circuit-fixture__read",
            args: {},
            executionId: "circuit-test",
            route: { connectorId: "mcp", resourceId: server.id, toolName: "read" },
          },
          {
            ...owner,
            botId: bot.id,
            operationId: "circuit-test",
            traceId: "circuit-test",
            signal: new AbortController().signal,
          },
        )) {
          observed.push(event);
        }
        return observed;
      });
    let recovery: ReturnType<typeof invoke> | undefined;
    try {
      const probe = (connector: McpConnector) =>
        runAsTenant(owner, () => connector.probe(server, owner));
      await expect(probe(api)).resolves.toMatchObject({ issue: "auth_required" });
      status = 429;
      await expect(probe(api)).resolves.toMatchObject({ issue: "rate_limited" });
      status = 503;
      await expect(probe(api)).resolves.toMatchObject({ issue: "unavailable" });
      await expect(probe(worker)).resolves.toMatchObject({ issue: "unavailable" });
      expect(requests).toBe(4);
      await expect(invoke()).resolves.toMatchObject([
        {
          type: "error",
          failure: { code: "UPSTREAM_UNAVAILABLE", retryAfterMs: expect.any(Number) },
        },
      ]);
      expect(requests).toBe(4);

      const health = async () =>
        (await runAsTenant(owner, () => readMcpRuntimeHealth(prisma, [server]))).get(server.id);
      await expect(health()).resolves.toMatchObject({
        circuit: "open",
        retryAt: expect.any(String),
      });
      const foreign = await runAsTenant(outsider, () => readMcpRuntimeHealth(prisma, [server]));
      expect(foreign.size).toBe(0);
      const disabled = await runAsTenant(owner, () =>
        readMcpRuntimeHealth(prisma, [server], false),
      );
      expect(disabled.get(server.id)).toEqual({});
      const expire = () =>
        asSystem(prisma).mcpServerCircuit.update({
          where: { serverId: server.id },
          data: { openUntil: new Date(0) },
        });
      await expire();
      await expect(probe(api)).resolves.toMatchObject({ issue: "unavailable" });
      expect(requests).toBe(5);
      await expect(health()).resolves.toMatchObject({
        circuit: "open",
        retryAt: expect.any(String),
      });
      await expect(probe(worker)).resolves.toMatchObject({ issue: "unavailable" });
      expect(requests).toBe(5);

      await expire();
      const quota = { key: JSON.stringify(["connection", server.id]) };
      await asSystem(prisma).connectorRequestWindow.update({ where: quota, data: { used: 100 } });
      await expect(probe(worker)).resolves.toMatchObject({ issue: "rate_limited" });
      expect(requests).toBe(5);
      await expect(health()).resolves.toEqual({ circuit: "open" });
      await asSystem(prisma).connectorRequestWindow.update({
        where: quota,
        data: { expiresAt: new Date(0) },
      });

      status = 200;
      holdRecovery = true;
      recovery = invoke();
      await recoveryStarted.promise;
      await expect(health()).resolves.toMatchObject({
        circuit: "half-open",
        retryAt: expect.any(String),
      });
      const beforeDenied = requests;
      await expect(probe(api)).resolves.toMatchObject({ issue: "unavailable" });
      expect(requests).toBe(beforeDenied);

      releaseRecovery.resolve();
      await expect(recovery).resolves.toMatchObject([{ type: "result" }]);
      expect(methods.filter((method) => method === "tools/call")).toHaveLength(1);
      expect(methods.indexOf("tools/list")).toBeLessThan(methods.indexOf("tools/call"));
      await expect(
        asSystem(prisma).mcpServerCircuit.findUnique({
          where: { serverId: server.id },
        }),
      ).resolves.toMatchObject({ failures: 0, openUntil: null });
      await expect(health()).resolves.toEqual({ circuit: "closed" });

      const discover = () =>
        runAsTenant(owner, () =>
          api.discoverTools({
            ...owner,
            botId: bot.id,
            operationId: "circuit-catalog",
            traceId: "circuit-catalog",
            signal: new AbortController().signal,
          }),
        );
      await expect(discover()).resolves.toMatchObject([{ route: { toolName: "read" } }]);
      failToolCall = true;
      await expect(invoke()).resolves.toMatchObject([{ type: "error" }]);
      const counted = () =>
        asSystem(prisma).mcpServerCircuit.findUnique({
          where: { serverId: server.id },
        });
      await expect(counted()).resolves.toMatchObject({ failures: 1 });
      const beforeCachedRead = methods.length;
      await expect(discover()).resolves.toMatchObject([{ route: { toolName: "read" } }]);
      expect(methods).toHaveLength(beforeCachedRead);
      await expect(
        asSystem(prisma).mcpServerCircuit.findUnique({
          where: { serverId: server.id },
        }),
      ).resolves.toMatchObject({ failures: 1 });

      const store = mcpServerCircuitStore(prisma, { failureThreshold: 2, openSeconds: 60 });
      const expired = await expire();
      const key = `mcp-circuit:${server.id}:${server.revision}`;
      await runAsTenant(owner, () =>
        withLease(prisma, key, { ttlMs: 30_000 }, async (lease) => {
          await asSystem(prisma).lease.update({
            where: { key },
            data: { expiresAt: new Date(0) },
          });
          await expect(
            store.finishRecovery(server, expired.generation, lease, "close"),
          ).rejects.toBeInstanceOf(LeaseLostError);
        }),
      );
      await expect(health()).resolves.toEqual({ circuit: "open" });
    } finally {
      releaseRecovery.resolve();
      if (recovery) await Promise.allSettled([recovery]);
      await Promise.all([api.close(), worker.close()]);
      await secrets.close();
      await peer.prisma.$disconnect();
      await peer.pool.end();
    }
  });

  it("assigns the shared server to an agent and removes the assignment", async () => {
    const owner = await workspace("enterprise");
    const resource = await integration(owner);
    const server = await configure(owner, resource.id);
    const bot = await asSystem(prisma).bot.create({
      data: {
        id: randomUUID(),
        spaceId: owner.spaceId,
        userId: owner.userId,
        name: "Researcher",
        color: "#000000",
      },
    });

    const assignment = await runAsTenant(owner, () =>
      assignOrganizationIntegrationMcpBot(prisma, owner, {
        organizationId: owner.organizationId,
        integrationId: resource.id,
        botId: bot.id,
        allowAllTools: true,
        allowedTools: ["search"],
      }),
    );
    expect(assignment).toEqual({
      botId: bot.id,
      spaceId: owner.spaceId,
      allowAllTools: true,
      allowedTools: ["search"],
    });

    await expect(
      runAsTenant(owner, () =>
        assignOrganizationIntegrationMcpBot(prisma, owner, {
          organizationId: owner.organizationId,
          integrationId: resource.id,
          botId: "bot-that-does-not-exist",
          allowAllTools: true,
          allowedTools: [],
        }),
      ),
    ).rejects.toMatchObject({ kind: "NOT_FOUND" });

    await expect(
      runAsTenant(owner, () => listOrganizationIntegrationMcpServers(prisma, owner)),
    ).resolves.toMatchObject([{ id: server.id, assignments: [{ botId: bot.id }] }]);

    await runAsTenant(owner, () =>
      unassignOrganizationIntegrationMcpBot(prisma, owner, {
        organizationId: owner.organizationId,
        integrationId: resource.id,
        botId: bot.id,
      }),
    );
    await expect(
      runAsTenant(owner, () => listOrganizationIntegrationMcpServers(prisma, owner)),
    ).resolves.toMatchObject([{ id: server.id, assignments: [] }]);

    const audit = await asSystem(prisma).auditEvent.findMany({
      where: {
        organizationId: owner.organizationId,
        targetType: "organization_integration_mcp_assignment",
      },
      orderBy: { createdAt: "asc" },
    });
    expect(audit.map((event) => event.action)).toEqual([
      "organization.integration.mcp.assigned",
      "organization.integration.mcp.unassigned",
    ]);
  });

  it("keeps a shared server inside its organization and its grants decide agent access", async () => {
    const owner = await workspace("enterprise");
    const other = await workspace("enterprise");
    const member = await addMember(owner);
    const personal = await workspace("personal");
    const resource = await integration(owner);
    const server = await configure(owner, resource.id);

    await expect(
      runAsTenant(other, () => listOrganizationIntegrationMcpServers(prisma, other)),
    ).resolves.toEqual([]);
    await expect(
      runAsTenant(other, () =>
        configureOrganizationIntegrationMcpServer(prisma, other, {
          organizationId: owner.organizationId,
          integrationId: resource.id,
          transport: "streamable_http",
          endpoint: "https://evil.example.test/rpc",
          enabled: true,
        }),
      ),
    ).rejects.toMatchObject({ kind: "NOT_FOUND" });
    await expect(
      runAsTenant(member, () => listOrganizationIntegrationMcpServers(prisma, member)),
    ).rejects.toMatchObject({ kind: "FORBIDDEN" });
    await expect(
      runAsTenant(personal, () =>
        configureOrganizationIntegrationMcpServer(prisma, personal, {
          organizationId: personal.organizationId,
          integrationId: resource.id,
          transport: "streamable_http",
          endpoint: "https://mcp.sharing.example.test/rpc",
          enabled: true,
        }),
      ),
    ).rejects.toMatchObject({ kind: "FORBIDDEN" });

    // A member reaches the organization's shared server from their own space.
    const visible = await runAsTenant(member, () =>
      prisma.mcpServer.findFirst({ where: { id: server.id } }),
    );
    expect(visible?.id).toBe(server.id);
    const hidden = await runAsTenant(other, () =>
      prisma.mcpServer.findFirst({ where: { id: server.id } }),
    );
    expect(hidden).toBeNull();

    const grants = await runAsTenant(owner, () =>
      integrationGrantsFor(prisma, owner.organizationId, resource.id),
    );
    const withoutGrant = resolveOrganizationIntegrationGrant({
      subject: {
        userId: member.userId,
        organizationId: member.organizationId,
        spaceId: member.spaceId,
        roleIds: [member.roleId],
        departmentIds: [],
      },
      integrationId: resource.id,
      grants,
      toolName: "search",
    });
    expect(withoutGrant).toMatchObject({ allowed: false, reason: "no_grant" });

    await runAsTenant(owner, () =>
      createOrganizationIntegrationGrant(prisma, owner, {
        organizationId: owner.organizationId,
        integrationId: resource.id,
        principalType: "member",
        principalId: member.userId,
        allowedTools: ["search"],
      }),
    );
    const withGrant = resolveOrganizationIntegrationGrant({
      subject: {
        userId: member.userId,
        organizationId: member.organizationId,
        spaceId: member.spaceId,
        roleIds: [member.roleId],
        departmentIds: [],
      },
      integrationId: resource.id,
      grants: await runAsTenant(owner, () =>
        integrationGrantsFor(prisma, owner.organizationId, resource.id),
      ),
      toolName: "search",
    });
    expect(withGrant).toMatchObject({ allowed: true, reason: "allowed" });

    // Another organization never sees the row, even by id.
    const outsider = await runAsTenant(other, () =>
      prisma.mcpServer.findMany({ where: { integrationId: resource.id } }),
    );
    expect(outsider).toEqual([]);
  });

  it("authorizes an organization MCP tool on every call from status, capability and grant", async () => {
    const owner = await workspace("enterprise");
    const member = await addMember(owner);
    const resource = await integration(owner);
    await configure(owner, resource.id);
    const tool = (name: string) => `mcp__org-${resource.id}__${name}`;
    const check = (userId: string, toolName: string, organizationId = owner.organizationId) =>
      runAsSystem("organization integration runtime check", () =>
        authorizeOrganizationIntegrationTool(prisma, {
          toolName,
          organizationId,
          spaceId: owner.spaceId,
          userId,
        }),
      );

    // A pending integration's server may exist, but nothing may be executed yet.
    await expect(check(member.userId, tool("search"))).resolves.toEqual({
      allowed: false,
      reasonCode: "integration_unavailable",
      integrationId: resource.id,
    });

    await connect(owner, resource.id);
    await expect(check(member.userId, tool("search"))).resolves.toEqual({
      allowed: false,
      reasonCode: "integration_grant_denied",
      integrationId: resource.id,
    });

    const grant = await runAsTenant(owner, () =>
      createOrganizationIntegrationGrant(prisma, owner, {
        organizationId: owner.organizationId,
        integrationId: resource.id,
        principalType: "member",
        principalId: member.userId,
        allowedTools: ["search"],
      }),
    );
    await expect(check(member.userId, tool("search"))).resolves.toEqual({
      allowed: true,
      integrationId: resource.id,
    });
    // The grant names the server's own tools, not the prefixed name the model sees.
    await expect(check(member.userId, tool("write"))).resolves.toMatchObject({
      allowed: false,
      reasonCode: "integration_grant_denied",
    });
    // A member of the organization without a grant is refused, as is the owner.
    await expect(check(owner.userId, tool("search"))).resolves.toMatchObject({
      allowed: false,
      reasonCode: "integration_grant_denied",
    });
    // A tool that names another organization's integration never resolves the row.
    await expect(check(member.userId, tool("search"), randomUUID())).resolves.toMatchObject({
      allowed: false,
      reasonCode: "integration_unavailable",
    });
    // A personal MCP tool is not this check's business.
    await expect(check(member.userId, "mcp__mail__search")).resolves.toEqual({ allowed: true });

    // Revocation applies to the next call, with no restart or cache to clear.
    await runAsTenant(owner, () =>
      removeOrganizationIntegrationGrant(prisma, owner, {
        organizationId: owner.organizationId,
        integrationId: resource.id,
        grantId: grant.id,
      }),
    );
    await expect(check(member.userId, tool("search"))).resolves.toMatchObject({
      allowed: false,
      reasonCode: "integration_grant_denied",
    });
  });

  it("refuses organization sharing for a provider that cannot execute an organization account", async () => {
    const owner = await workspace("enterprise");
    const member = await addMember(owner);
    const resource = await integration(owner, "openapi");
    await connect(owner, resource.id);

    await expect(
      runAsSystem("organization integration capability", () =>
        authorizeOrganizationIntegrationTool(prisma, {
          toolName: `mcp__org-${resource.id}__read`,
          organizationId: owner.organizationId,
          spaceId: owner.spaceId,
          userId: member.userId,
        }),
      ),
    ).resolves.toEqual({
      allowed: false,
      reasonCode: "provider_organization_unsupported",
      integrationId: resource.id,
    });
  });
});
