import type { ConnectorTool } from "@ella/adapter-kit";
import type * as Core from "@ella/core";
import { APPROVAL_EXECUTION_TTL_MS } from "@ella/core";
import {
  approvalRequestHash,
  legacyApprovalRequestHash,
} from "@ella/core/node/approval-effect-key";
import type * as Db from "@ella/db";
import { APPROVAL_EXPIRED_RESULT, recordAuditEvent, recordAuditEventInTransaction } from "@ella/db";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  boundDirectApprovalRequest,
  catalogApprovalRequest,
  catalogIdForRoute,
  createApprovedEffectReplayQueue,
} from "../../approvals/approval-effect.js";
import {
  catalogEntries,
  lazyCatalogTools,
  resolveCatalogCall,
} from "../../tools/lazy-tool-catalog.js";
import { toolManifestDigest } from "../../tools/tool-manifest-digest.js";
import { CATALOG_APPROVAL_TOOL, claimEffect, recordEffect } from "../lifecycle/run-effects.js";
import { gateToolCall } from "./run-tool-gate.js";
import type { ToolRequest } from "./run-tool-request.js";
import { resolveToolRequest } from "./run-tool-request.js";
import { authorizeToolCall } from "./tool-authorization.js";

const plans = vi.hoisted(() => [] as string[]);
const tx = {} as Db.Prisma.TransactionClient;
const reviewOnly = vi.hoisted(() => [] as (boolean | undefined)[]);
vi.mock("@ella/core", async (importOriginal) => {
  const core = await importOriginal<typeof Core>();
  return {
    ...core,
    planActionGate: (input: Parameters<typeof core.planActionGate>[0]) => {
      const plan = core.planActionGate(input);
      plans.push(plan);
      reviewOnly.push(input.reviewOnly);
      return plan;
    },
  };
});
vi.mock("@ella/db", async (importOriginal) => ({
  ...(await importOriginal<typeof Db>()),
  recordAuditEvent: vi.fn(async () => {}),
  recordAuditEventInTransaction: vi.fn(async () => {}),
}));
// Recording the effect a person answers is where an ask begins; the test stops there.
vi.mock("../lifecycle/run-effects.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  recordEffect: vi.fn(async () => {
    throw new Error("asks the user");
  }),
  claimEffect: vi.fn(async () => true),
}));
vi.mock("./tool-authorization.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  authorizeToolCall: vi.fn(),
}));

beforeEach(() => {
  vi.mocked(recordAuditEvent).mockReset().mockResolvedValue("recorded");
  vi.mocked(recordAuditEventInTransaction).mockReset().mockResolvedValue();
  vi.mocked(recordEffect)
    .mockReset()
    .mockImplementation(async () => {
      throw new Error("asks the user");
    });
  vi.mocked(claimEffect).mockReset().mockResolvedValue(true);
  vi.mocked(authorizeToolCall)
    .mockReset()
    .mockResolvedValue({
      allowed: true,
      reasonCode: "allowed",
      authorizationPolicyVersion: 8,
      authorizationSnapshotVersion: 2,
      authorizationSnapshotPolicyVersion: 7,
      roleIds: ["system:org-1:member"],
      departmentIds: [],
      authorizationSource: "live",
    });
});

const loginUse = {
  kind: "login" as const,
  login: "work",
  site: "https://login.example.test",
  title: "login.example.test",
  fields: ["Password"],
  savedAt: "2026-09-01T00:00:01.000Z",
};
const browserManifest = {
  name: "browser_act",
  manifest: {
    manifestVersion: 1 as const,
    provenance: { source: "builtin" as const, id: "browser_act" },
    risk: "L1" as const,
    effect: "read" as const,
    destinations: [],
    secretRequirements: [],
    sandboxRequirements: [],
  },
};
const policySnapshot = {
  policyVersion: 1 as const,
  actorUserId: "user-1",
  botId: "bot-1",
  approvalMode: "auto" as const,
  rules: [],
  capturedAt: "2026-11-28T00:00:00.000Z",
};

function gate(options: {
  trigger?: string;
  neverAsk?: boolean;
  rule?: "always_allow" | "deny";
  asks?: boolean;
  frozenReviewerMissing?: boolean;
}) {
  const args = { actions: [{ kind: "fill_secret", ref: "e1", secret: "work", field: "Password" }] };
  const executionId = JSON.stringify(["pi-tool", "main", "call-1"]);
  const request: ToolRequest = {
    name: "browser_act",
    requestedName: "browser_act",
    requestedManifestVersion: 1,
    args,
    executionId,
    connectorCall: { tool: "browser_act", args, executionId, route: undefined },
    effectRequest: args,
    resolvedTool: undefined,
    catalogRemapped: false,
    nextApprovedTool: undefined,
    approvedEffectKey: undefined,
    replayEffectToolName: "browser_act",
    fleetSummary: undefined,
    heldForApproval: false,
    settingsChange: false,
    ignoresAllowRules: false,
    purchase: undefined,
    cardUse: undefined,
    loginUse: options.asks === false ? undefined : loginUse,
  };
  const ctx = {
    deps: { prisma: { externalEffect: { findMany: async () => [] } } },
    run: {
      id: "run-1",
      userId: "user-1",
      spaceId: "space-1",
      botId: "bot-1",
      trigger: options.trigger ?? "user",
      policySnapshot,
    },
    runId: "run-1",
    bot: { id: "bot-1", name: "Helper" },
    thread: { id: "thread-1" },
    context: { signal: new AbortController().signal },
    source: { ownerStartedRun: true },
    tools: { offered: [browserManifest], connector: new Map(), connectedPlugins: [] },
    state: {
      pageUrl: "https://login.example.test/account",
      tainted: false,
      effects: { consumedIds: new Set(), counts: new Map(), occurrences: [] },
    },
    trust: {
      loadApprovalRules: async () =>
        options.rule
          ? [{ effect: options.rule, matchKind: "tool", matchValue: "browser_act" }]
          : [],
      loadAutoReviewPreference: async () => ({
        enabled: Boolean(options.frozenReviewerMissing),
        skipApprovals: Boolean(options.neverAsk),
      }),
      loadApprovalModel: async () => (options.frozenReviewerMissing ? (undefined as never) : null),
      loadIncludedApprovalChecker: async () => null,
    },
  };
  return gateToolCall(ctx as never, request, undefined).then(
    (outcome) => outcome,
    (error: Error) => error.message,
  );
}

describe("gateToolCall: live authorization", () => {
  it("denies and audits before approval or an external effect can be claimed", async () => {
    vi.mocked(authorizeToolCall).mockResolvedValueOnce({
      allowed: false,
      reasonCode: "permission_missing",
      authorizationPolicyVersion: 9,
      authorizationSnapshotVersion: 2,
      authorizationSnapshotPolicyVersion: 7,
      roleIds: ["system:org-1:member"],
      departmentIds: [],
      authorizationSource: "live",
    });
    const outcome = await gate({});
    expect(outcome).toMatchObject({ result: { error: expect.stringContaining("not permitted") } });
    expect(recordEffect).not.toHaveBeenCalled();
    expect(recordAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "tool.denied",
        outcome: "denied",
        metadata: expect.objectContaining({
          authorizationPolicyVersion: 9,
          authorizationSnapshotVersion: 2,
          authorizationSnapshotPolicyVersion: 7,
          authorizationReasonCode: "permission_missing",
          authorizationSource: "live",
          requestHash: expect.any(String),
        }),
      }),
    );
  });
});

describe("gateToolCall: read-only execution audit", () => {
  function readOnlyGate() {
    const args = { path: "notes.md" };
    const request: ToolRequest = {
      name: "read_file",
      requestedName: "read_file",
      requestedManifestVersion: 1,
      args,
      executionId: "call-read-1",
      connectorCall: { tool: "read_file", args, executionId: "call-read-1", route: undefined },
      effectRequest: args,
      resolvedTool: undefined,
      catalogRemapped: false,
      nextApprovedTool: undefined,
      approvedEffectKey: undefined,
      replayEffectToolName: "read_file",
      fleetSummary: undefined,
      heldForApproval: false,
      settingsChange: false,
      ignoresAllowRules: false,
      purchase: undefined,
      cardUse: undefined,
      loginUse: undefined,
    };
    const ctx = {
      deps: {
        prisma: {
          $transaction: async (write: (client: Db.Prisma.TransactionClient) => unknown) =>
            write(tx),
        },
      },
      run: {
        id: "run-1",
        userId: "user-1",
        spaceId: "space-1",
        botId: "bot-1",
        threadId: "thread-1",
        trigger: "user",
        policySnapshot,
      },
      runId: "run-1",
      bot: { id: "bot-1", name: "Helper" },
      thread: { id: "thread-1" },
      context: { signal: new AbortController().signal },
      source: { ownerStartedRun: true },
      tools: {
        offered: [
          {
            name: "read_file",
            manifest: {
              ...browserManifest.manifest,
              provenance: { source: "builtin", id: "read_file" },
              effect: "read",
            },
          },
        ],
        connector: new Map(),
        connectedPlugins: [],
      },
      state: {
        tainted: false,
        effects: { consumedIds: new Set(), counts: new Map(), occurrences: [] },
      },
      trust: {
        loadApprovalRules: async () => [],
        loadAutoReviewPreference: async () => ({ enabled: false, skipApprovals: false }),
      },
    };
    return gateToolCall(ctx as never, request, undefined);
  }

  it("records requested and policy_decided even when the tool has no effect row", async () => {
    const outcome = await readOnlyGate();
    expect(outcome).toHaveProperty("call.name", "read_file");
    expect(vi.mocked(recordAuditEvent).mock.calls.map(([row]) => row.action)).toEqual([
      "tool.requested",
      "tool.policy_decided",
    ]);
    expect(recordEffect).not.toHaveBeenCalled();
    expect(recordAuditEventInTransaction).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ action: "tool.started" }),
    );
    for (const [row] of vi.mocked(recordAuditEvent).mock.calls) {
      expect(row.metadata).toMatchObject({
        stage: row.action === "tool.requested" ? "requested" : "policy_decided",
        requestHash: expect.any(String),
        policyVersion: 1,
        manifestVersion: 1,
      });
    }
  });

  it("refuses a read-only call before execution when its started stage cannot be recorded", async () => {
    vi.mocked(recordAuditEventInTransaction).mockRejectedValueOnce(new Error("audit down"));
    await expect(readOnlyGate()).resolves.toMatchObject({
      result: { error: expect.stringContaining("audit record") },
    });
  });

  it.each([
    [0, "failed"],
    [1, "failed"],
    [0, "unavailable"],
    [1, "unavailable"],
  ] as const)(
    "fails closed when read-only audit write %i returns %s",
    async (failedWrite, status) => {
      vi.mocked(recordAuditEvent)
        .mockResolvedValueOnce("recorded")
        .mockResolvedValueOnce(failedWrite === 1 ? status : "recorded");
      if (failedWrite === 0) vi.mocked(recordAuditEvent).mockReset().mockResolvedValueOnce(status);
      const outcome = await readOnlyGate();
      expect(outcome).toMatchObject({ result: { error: expect.stringContaining("audit record") } });
      expect(vi.mocked(recordAuditEvent).mock.calls.length).toBe(failedWrite + 1);
    },
  );
});

describe("gateToolCall: stored approval binding", () => {
  const args = { path: "notes.md" };
  const toolName = "read_file";
  const destination = "workspace/notes.md";
  const now = Date.parse("2026-11-28T00:00:00.000Z");
  const manifest = {
    manifestVersion: 1 as const,
    provenance: { source: "builtin" as const, id: toolName },
    risk: "L2" as const,
    effect: "external_read" as const,
    destinations: [{ kind: "workspace" as const, argument: "path" }],
    secretRequirements: [],
    sandboxRequirements: [],
  };
  const manifestDigest = toolManifestDigest(manifest);

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
  });
  afterEach(() => vi.useRealTimers());

  function storedEffect(overrides: Record<string, unknown> = {}) {
    return {
      id: "effect-1",
      runId: "run-1",
      spaceId: "space-1",
      kind: toolName,
      status: "approved",
      request: args,
      idempotencyKey: "tool:run-1:read_file:1",
      updatedAt: new Date(now),
      approvalBotId: "bot-1",
      approvalToolName: toolName,
      approvalManifestVersion: 1,
      approvalManifestDigest: manifestDigest,
      approvalRequestedToolName: toolName,
      approvalRequestedManifestVersion: 1,
      approvalRequestHash: approvalRequestHash({
        actorUserId: "user-1",
        botId: "bot-1",
        runId: "run-1",
        toolName,
        manifestVersion: 1,
        manifestDigest,
        requestedToolName: toolName,
        requestedManifestVersion: 1,
        destination,
        request: args,
      }),
      approvalDestination: destination,
      approvedByUserId: "approver-1",
      approvedAt: new Date(now),
      expiresAt: new Date(now + APPROVAL_EXECUTION_TTL_MS),
      ...overrides,
    };
  }

  async function replay(
    effect: ReturnType<typeof storedEffect>,
    options: { requestedName?: string; requestedManifestVersion?: number } = {},
  ) {
    vi.mocked(recordEffect).mockResolvedValue({ duplicate: true, effect } as never);
    const executionId = JSON.stringify(["pi-tool", "main", "approved-call"]);
    const request: ToolRequest = {
      name: toolName,
      requestedName: options.requestedName ?? toolName,
      requestedManifestVersion: options.requestedManifestVersion ?? 1,
      args,
      executionId,
      connectorCall: { tool: toolName, args, executionId },
      effectRequest: args,
      resolvedTool: {
        name: toolName,
        manifest,
      } as unknown as ToolRequest["resolvedTool"],
      catalogRemapped: false,
      nextApprovedTool: toolName,
      approvedEffectKey: effect.idempotencyKey,
      replayEffectToolName: toolName,
      fleetSummary: undefined,
      heldForApproval: false,
      settingsChange: false,
      ignoresAllowRules: false,
      purchase: undefined,
      cardUse: undefined,
      loginUse: undefined,
    };
    const ctx = {
      deps: { prisma: { attempt: { count: async () => 1 } } },
      run: {
        id: "run-1",
        userId: "user-1",
        spaceId: "space-1",
        botId: "bot-1",
        trigger: "user",
        policySnapshot,
      },
      runId: "run-1",
      bot: { id: "bot-1", name: "Helper" },
      thread: { id: "thread-1" },
      context: { signal: new AbortController().signal },
      source: { ownerStartedRun: true },
      tools: { offered: [], connector: new Map(), connectedPlugins: [] },
      state: {
        tainted: false,
        effects: { consumedIds: new Set(), counts: new Map(), occurrences: [] },
      },
      trust: {
        loadApprovalRules: async () => [],
        loadAutoReviewPreference: async () => ({ enabled: false, skipApprovals: false }),
        loadTrustedConnectors: async () => new Set(),
        loadTrustedSites: async () => new Set(),
      },
    };
    return gateToolCall(ctx as never, request, undefined);
  }

  it("claims an exact unexpired approval", async () => {
    await expect(replay(storedEffect())).resolves.toHaveProperty("call");
    expect(vi.mocked(recordAuditEvent).mock.calls.map(([input]) => input)).toContainEqual(
      expect.objectContaining({
        action: "tool.approved",
        outcome: "success",
        metadata: expect.objectContaining({
          contractVersion: 2,
          stage: "approved",
          botId: "bot-1",
          effectId: "effect-1",
          effectKey: "tool:run-1:read_file:1",
          approvalApprovedByUserId: "approver-1",
        }),
      }),
    );
    expect(claimEffect).toHaveBeenCalledWith(
      expect.anything(),
      "run-1",
      "effect-1",
      "approved",
      expect.objectContaining({ toolName, destination }),
      expect.any(Function),
    );
  });

  it("fails closed before claiming when an approval audit is unavailable", async () => {
    vi.mocked(recordAuditEvent)
      .mockResolvedValueOnce("recorded")
      .mockResolvedValueOnce("unavailable");
    await expect(replay(storedEffect())).resolves.toMatchObject({
      result: { error: expect.stringContaining("approval audit record") },
      replayed: true,
    });
    expect(claimEffect).not.toHaveBeenCalled();
  });

  it("does not let an approved replay bypass revoked authorization", async () => {
    vi.mocked(authorizeToolCall).mockResolvedValueOnce({
      allowed: false,
      reasonCode: "membership_revoked",
      authorizationPolicyVersion: 9,
      authorizationSnapshotVersion: 2,
      roleIds: [],
      departmentIds: [],
      authorizationSource: "live",
    });
    await expect(replay(storedEffect())).resolves.toMatchObject({
      result: { error: expect.stringContaining("current workspace authorization") },
    });
    expect(claimEffect).not.toHaveBeenCalled();
  });

  it("refuses an expired approval before claiming it", async () => {
    await expect(replay(storedEffect({ expiresAt: new Date(now) }))).resolves.toEqual({
      result: APPROVAL_EXPIRED_RESULT,
      replayed: true,
    });
    expect(claimEffect).not.toHaveBeenCalled();
  });

  it.each([
    ["wrapper", { requestedName: "installed_execute_tool" }],
    ["wrapper version", { requestedManifestVersion: 2 }],
  ] as const)("refuses an approval replayed through a changed %s", async (_label, options) => {
    await expect(replay(storedEffect(), options)).resolves.toMatchObject({
      result: { error: expect.stringContaining("Approval binding mismatch") },
      replayed: true,
    });
    expect(claimEffect).not.toHaveBeenCalled();
  });

  it.each([
    ["missing", { approvalRequestHash: null }],
    ["foreign bot", { approvalBotId: "bot-2" }],
    ["changed request", { request: { path: "other.md" } }],
    ["foreign run", { runId: "run-2" }],
    ["changed requested tool", { approvalRequestedToolName: "installed_execute_tool" }],
    ["changed requested version", { approvalRequestedManifestVersion: 2 }],
  ])("refuses a %s approval before claiming it", async (_label, overrides) => {
    await expect(replay(storedEffect(overrides))).resolves.toMatchObject({
      result: { error: expect.stringContaining("Approval") },
      replayed: true,
    });
    expect(claimEffect).not.toHaveBeenCalled();
  });
});

describe("gateToolCall: durable replay across exposure changes", () => {
  const now = Date.parse("2026-11-28T00:00:00.000Z");
  const approvedArgs = { text: "approved exactly" };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
  });
  afterEach(() => vi.useRealTimers());

  async function replayAcrossPaths(options: {
    originalPath: "catalog" | "direct";
    livePath: "catalog" | "direct";
    connectorId?: string;
    originalPrefix?: string;
    livePrefix?: string;
    resolvedName?: string;
    liveName?: string;
    liveRouteOverride?: Partial<{
      connectorId: string;
      resourceId: string;
      resourceRevision: number;
      connectionId: string;
      toolName: string;
    }>;
    tamperApprovedArgs?: boolean;
    omitManifestDigest?: boolean;
    liveManifestRisk?: "L3" | "L4";
  }) {
    const connectorId = options.connectorId ?? "installed";
    const resolvedName = options.resolvedName ?? "notes.write";
    const route = {
      connectorId,
      resourceId: "resource-1",
      resourceRevision: 7,
      connectionId: "connection-1",
      toolName: "notes.write",
    };
    const destination = `${connectorId}/${route.resourceId}@${route.resourceRevision}`;
    const inner: ConnectorTool = {
      name: resolvedName,
      description: "Write a note",
      inputSchema: {
        type: "object",
        properties: { text: { type: "string" } },
        required: ["text"],
        additionalProperties: false,
      },
      readOnly: false,
      route,
      manifest: {
        manifestVersion: 1,
        provenance: { source: "integration", integrationId: connectorId, toolName: "notes.write" },
        risk: "L3",
        effect: "external_write",
        destinations: [{ kind: "external_service", service: "notes", id: route.resourceId }],
        secretRequirements: [{ kind: "connection", name: route.connectionId }],
        sandboxRequirements: [{ kind: "network", access: "write" }],
      },
    };
    const manifestDigest = toolManifestDigest(inner.manifest!);
    const originalWrapper = lazyCatalogTools(
      options.originalPrefix ?? (connectorId === "mcp" ? "connectors" : connectorId),
      connectorId,
      "connected",
    )[2]!;
    const liveWrapper = lazyCatalogTools(
      options.livePrefix ?? (connectorId === "mcp" ? "connectors" : connectorId),
      connectorId,
      "connected",
    )[2]!;
    const requestedName = options.originalPath === "catalog" ? originalWrapper.name : resolvedName;
    const requestedManifestVersion =
      options.originalPath === "catalog" ? originalWrapper.manifest!.manifestVersion : 1;
    const canonicalRequest =
      options.originalPath === "catalog"
        ? catalogApprovalRequest(
            requestedName,
            { id: catalogIdForRoute(route), arguments: approvedArgs },
            CATALOG_APPROVAL_TOOL,
            route,
          )
        : boundDirectApprovalRequest(route, approvedArgs, CATALOG_APPROVAL_TOOL);
    const changedArgs = { text: "tampered after approval" };
    const storedRequest = options.tamperApprovedArgs
      ? options.originalPath === "catalog"
        ? catalogApprovalRequest(
            requestedName,
            { id: catalogIdForRoute(route), arguments: changedArgs },
            CATALOG_APPROVAL_TOOL,
            route,
          )
        : boundDirectApprovalRequest(route, changedArgs, CATALOG_APPROVAL_TOOL)
      : canonicalRequest;
    const hashRequest = {
      actorUserId: "user-1",
      botId: "bot-1",
      runId: "run-1",
      toolName: resolvedName,
      manifestVersion: 1,
      manifestDigest,
      requestedToolName: requestedName,
      requestedManifestVersion,
      destination,
      request: canonicalRequest,
    };
    const requestHash = options.omitManifestDigest
      ? legacyApprovalRequestHash({
          actorUserId: hashRequest.actorUserId,
          botId: hashRequest.botId,
          runId: hashRequest.runId,
          toolName: hashRequest.toolName,
          manifestVersion: hashRequest.manifestVersion,
          requestedToolName: hashRequest.requestedToolName,
          requestedManifestVersion: hashRequest.requestedManifestVersion,
          destination: hashRequest.destination,
          request: hashRequest.request,
        })
      : approvalRequestHash(hashRequest);
    const effect = {
      id: "effect-1",
      runId: "run-1",
      spaceId: "space-1",
      kind: resolvedName,
      status: "approved",
      request: storedRequest,
      idempotencyKey: "tool:run-1:notes.write:1",
      updatedAt: new Date(now),
      approvalBotId: "bot-1",
      approvalToolName: resolvedName,
      approvalManifestVersion: 1,
      approvalManifestDigest: options.omitManifestDigest ? null : manifestDigest,
      approvalRequestedToolName: requestedName,
      approvalRequestedManifestVersion: requestedManifestVersion,
      approvalRequestHash: requestHash,
      approvalDestination: destination,
      approvedByUserId: "approver-1",
      approvedAt: new Date(now),
      expiresAt: new Date(now + APPROVAL_EXECUTION_TTL_MS),
    };
    const liveInner = (
      options.liveManifestRisk
        ? { ...inner, manifest: { ...inner.manifest!, risk: options.liveManifestRisk } }
        : options.liveRouteOverride
          ? { ...inner, route: { ...route, ...options.liveRouteOverride } }
          : inner
    ) as ConnectorTool;
    const liveTool =
      options.livePath === "catalog"
        ? liveWrapper
        : { ...liveInner, name: options.liveName ?? resolvedName };
    const offered = [liveTool];
    const liveConnectorTool = liveTool as ConnectorTool;
    const connector = new Map<string, ConnectorTool>([[liveConnectorTool.name, liveConnectorTool]]);
    vi.mocked(recordEffect).mockResolvedValue({ duplicate: true, effect } as never);
    const updateMany = vi.fn(async () => ({ count: 1 }));
    const tx = { externalEffect: { updateMany } } as unknown as Db.Prisma.TransactionClient;
    const ctx = {
      deps: {
        prisma: {
          attempt: { count: async () => 1 },
          run: { findUnique: async () => ({ status: "running" }) },
          externalEffect: { updateMany, findMany: async () => [] },
          $transaction: async (write: (client: Db.Prisma.TransactionClient) => unknown) =>
            write(tx),
        },
        connector: {
          resolveCall: async (call: Parameters<typeof resolveCatalogCall>[0]) =>
            call.route?.toolName === liveWrapper.route!.toolName
              ? resolveCatalogCall(call, catalogEntries([liveInner]))
              : undefined,
        },
      },
      run: {
        id: "run-1",
        userId: "user-1",
        spaceId: "space-1",
        threadId: "thread-1",
        botId: "bot-1",
        trigger: "user",
        policySnapshot,
      },
      runId: "run-1",
      bot: { id: "bot-1", name: "Helper" },
      thread: { id: "thread-1" },
      context: { signal: new AbortController().signal },
      source: { ownerStartedRun: true },
      tools: {
        offered,
        connector,
        connectedPlugins: [],
        approvedReplays: createApprovedEffectReplayQueue([
          {
            kind: resolvedName,
            request: storedRequest,
            idempotencyKey: effect.idempotencyKey,
            approvalBotId: "bot-1",
            approvalToolName: resolvedName,
            approvalManifestVersion: 1,
            approvalManifestDigest: options.omitManifestDigest ? null : manifestDigest,
            approvalRequestedToolName: requestedName,
            approvalRequestedManifestVersion: requestedManifestVersion,
            approvalRequestHash: requestHash,
            approvalDestination: destination,
          } as never,
        ]),
      },
      state: {
        tainted: false,
        effects: { consumedIds: new Set(), counts: new Map(), occurrences: [] },
      },
      trust: {
        loadApprovalRules: async () => [],
        loadAutoReviewPreference: async () => ({ enabled: false, skipApprovals: false }),
        loadTrustedConnectors: async () => new Set(),
        loadTrustedSites: async () => new Set(),
      },
    };
    vi.mocked(recordEffect).mockResolvedValue({ duplicate: true, effect } as never);
    const modelArgs =
      options.livePath === "catalog"
        ? { id: catalogIdForRoute(route), arguments: { text: "model reconstruction" } }
        : { text: "model reconstruction" };
    const resolved = await resolveToolRequest(ctx as never, liveTool.name, modelArgs, "call-1");
    return {
      ctx,
      resolved,
      updateMany,
      liveToolName: liveTool.name,
      modelArgs,
      effect,
      canonicalRequest,
      requestHash,
      requestedName,
      requestedManifestVersion,
      resolvedName,
    };
  }

  it.each([
    ["catalog shrank to direct", { originalPath: "catalog", livePath: "direct" }],
    ["direct grew into catalog", { originalPath: "direct", livePath: "catalog" }],
    [
      "collision uniquified a direct tool",
      {
        originalPath: "direct",
        livePath: "direct",
        liveName: "installed__resource-1__notes.write",
      },
    ],
    [
      "the MCP wrapper was renamed",
      {
        originalPath: "catalog",
        livePath: "catalog",
        connectorId: "mcp",
        originalPrefix: "mcp",
        livePrefix: "connectors",
        resolvedName: "mcp__demo__notes_write",
      },
    ],
  ] as const)("keeps the original approval binding when %s", async (_label, options) => {
    const result = await replayAcrossPaths(options);
    expect(result.resolved).toMatchObject({
      args: approvedArgs,
      approvalReplay: {
        botId: "bot-1",
        toolName: result.resolvedName,
        requestedToolName: result.requestedName,
        requestHash: result.requestHash,
        pathRemapped: true,
      },
    });
    const outcome = await gateToolCall(result.ctx as never, result.resolved as never, undefined);
    expect(vi.mocked(recordEffect).mock.calls[0]?.[8]).toMatchObject({
      toolName: result.resolvedName,
      requestedToolName: result.requestedName,
      requestHash: result.requestHash,
    });
    expect(outcome).toMatchObject({ call: expect.anything() });
    expect(vi.mocked(recordEffect).mock.calls[0]?.[4]).toEqual(result.canonicalRequest);
    expect(claimEffect).toHaveBeenCalledWith(
      expect.anything(),
      "run-1",
      "effect-1",
      "approved",
      expect.objectContaining({
        requestedToolName: result.requestedName,
        requestedManifestVersion: result.requestedManifestVersion,
        requestHash: result.requestHash,
      }),
      expect.any(Function),
    );
  });

  it.each([
    ["resource", { resourceId: "resource-2" }],
    ["connection", { connectionId: "connection-2" }],
    ["revision", { resourceRevision: 8 }],
    ["operation", { toolName: "notes.delete" }],
  ] as const)("refuses a replay whose live %s changed", async (_label, liveRouteOverride) => {
    const result = await replayAcrossPaths({
      originalPath: "direct",
      livePath: "direct",
      liveRouteOverride,
    });
    expect(result.resolved).toMatchObject({
      error: expect.stringContaining("different connector resource"),
    });
    expect(recordEffect).not.toHaveBeenCalled();
    expect(claimEffect).not.toHaveBeenCalled();
  });

  it("refuses an approved request whose manifest content changed without a version bump", async () => {
    const result = await replayAcrossPaths({
      originalPath: "direct",
      livePath: "direct",
      liveManifestRisk: "L4",
    });
    await expect(
      gateToolCall(result.ctx as never, result.resolved as never, undefined),
    ).resolves.toMatchObject({
      result: { error: expect.stringContaining("Approval binding mismatch") },
      replayed: true,
    });
    expect(claimEffect).not.toHaveBeenCalled();
    expect(result.updateMany).toHaveBeenCalledWith({
      where: {
        runId: "run-1",
        status: "approved",
        approvalRequestHash: result.requestHash,
      },
      data: expect.objectContaining({
        status: "intended",
        approvalManifestDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
        reviewDecision: null,
        reviewReason: null,
        reviewModel: null,
        approvedByUserId: null,
        approvedAt: null,
        expiresAt: null,
      }),
    });
    expect(recordAuditEventInTransaction).toHaveBeenCalledWith(
      expect.objectContaining({ externalEffect: { updateMany: result.updateMany } }),
      expect.objectContaining({
        action: "tool.denied",
        metadata: expect.objectContaining({ reason: "approval_binding_mismatch" }),
      }),
    );
    expect(recordAuditEvent).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: "tool.denied" }),
    );
    const fresh = await resolveToolRequest(
      result.ctx as never,
      result.liveToolName,
      result.modelArgs,
      "call-2",
    );
    expect(fresh).not.toHaveProperty("error");
    expect((fresh as ToolRequest).approvalReplay).toBeUndefined();
    expect(claimEffect).not.toHaveBeenCalled();
  });

  it("keeps a persisted pre-digest approval executable with its legacy request hash", async () => {
    const result = await replayAcrossPaths({
      originalPath: "direct",
      livePath: "direct",
      omitManifestDigest: true,
    });
    await expect(
      gateToolCall(result.ctx as never, result.resolved as never, undefined),
    ).resolves.toMatchObject({ call: expect.anything() });
    expect(claimEffect).toHaveBeenCalledWith(
      expect.anything(),
      "run-1",
      "effect-1",
      "approved",
      expect.objectContaining({ requestHash: result.requestHash }),
      expect.any(Function),
    );
  });

  it("refuses an approved request tampered after the digest was stored", async () => {
    const result = await replayAcrossPaths({
      originalPath: "direct",
      livePath: "direct",
      tamperApprovedArgs: true,
    });
    expect(result.resolved).toMatchObject({ args: { text: "tampered after approval" } });
    await expect(
      gateToolCall(result.ctx as never, result.resolved as never, undefined),
    ).resolves.toMatchObject({
      result: { error: expect.stringContaining("Approval binding mismatch") },
      replayed: true,
    });
    expect(claimEffect).not.toHaveBeenCalled();
  });
});

describe("gateToolCall: unified policy floor", () => {
  function policyGate(decision: "deny" | "ask", storedSnapshot: unknown = policySnapshot) {
    const name = decision === "ask" ? "read_file" : "write_file";
    const args = decision === "ask" ? { path: "notes.md" } : { path: "notes.md", content: "hello" };
    const executionId = JSON.stringify(["pi-tool", "main", "policy-call"]);
    const request: ToolRequest = {
      name,
      requestedName: name,
      requestedManifestVersion: 1,
      args,
      executionId,
      connectorCall: { tool: name, args, executionId },
      effectRequest: args,
      resolvedTool: {
        name,
        manifest: {
          manifestVersion: 1,
          provenance: { source: "builtin", id: name },
          risk: decision === "ask" ? "L2" : "L1",
          effect: decision === "ask" ? "external_read" : "workspace_write",
          destinations: [{ kind: "workspace", argument: "path" }],
          secretRequirements: [],
          sandboxRequirements: [],
        },
      } as unknown as ToolRequest["resolvedTool"],
      catalogRemapped: false,
      nextApprovedTool: undefined,
      approvedEffectKey: undefined,
      replayEffectToolName: name,
      fleetSummary: undefined,
      heldForApproval: false,
      settingsChange: false,
      ignoresAllowRules: false,
      purchase: undefined,
      cardUse: undefined,
      loginUse: undefined,
    };
    const ctx = {
      deps: { prisma: { attempt: { count: async () => 1 } } },
      run: {
        id: "run-1",
        userId: "user-1",
        spaceId: "space-1",
        botId: "bot-1",
        trigger: "user",
        policySnapshot: storedSnapshot,
      },
      runId: "run-1",
      bot: { id: "bot-1", name: "Helper" },
      thread: { id: "thread-1" },
      context: { signal: new AbortController().signal },
      source: { ownerStartedRun: true },
      tools: { offered: [browserManifest], connector: new Map(), connectedPlugins: [] },
      state: {
        tainted: false,
        effects: { consumedIds: new Set(), counts: new Map(), occurrences: [] },
      },
      trust: {
        loadApprovalRules: async () => [],
        loadAutoReviewPreference: async () => ({ enabled: false, skipApprovals: true }),
      },
    };
    return gateToolCall(ctx as never, request, undefined).then(
      (outcome) => outcome,
      (error: Error) => error.message,
    );
  }

  it("refuses a policy deny before recording an effect", async () => {
    expect(
      await policyGate("deny", {
        ...policySnapshot,
        approvalMode: "never",
        rules: [
          {
            id: "rule-1",
            effect: "deny",
            matchKind: "tool",
            matchValue: "write_file",
            createdAt: "2026-11-28T00:00:00.000Z",
          },
        ],
      }),
    ).toEqual({
      result: { error: expect.stringContaining("is blocked in this space") },
    });
  });

  it.each([
    ["missing", null],
    ["malformed", { policyVersion: 1 }],
    ["foreign actor", { ...policySnapshot, actorUserId: "user-2" }],
    ["foreign bot", { ...policySnapshot, botId: "bot-2" }],
    ["unsupported version", { ...policySnapshot, policyVersion: 2 }],
  ])("fails closed on a %s policy snapshot", async (_label, snapshot) => {
    expect(await policyGate("ask", snapshot)).toEqual({
      result: { error: expect.stringContaining("tool policy") },
    });
    expect(recordEffect).not.toHaveBeenCalled();
  });

  it("forces approval even when Never ask and the legacy gate would allow", async () => {
    expect(
      await policyGate("ask", {
        ...policySnapshot,
        approvalMode: "never",
        rules: [
          {
            id: "rule-1",
            effect: "require_approval",
            matchKind: "tool",
            matchValue: "read_file",
            createdAt: "2026-11-28T00:00:00.000Z",
          },
        ],
      }),
    ).toBe("asks the user");
  });
});

describe("gateToolCall: a login that asks first", () => {
  beforeEach(() => {
    plans.length = 0;
  });

  it("asks the user every time in Ask and Auto, even over an Always allow rule", async () => {
    for (const options of [{}, { rule: "always_allow" as const }]) {
      plans.length = 0;
      expect(await gate(options)).toBe("asks the user");
      expect(plans).toEqual(["ask"]);
    }
  });

  it("runs it without asking in Never ask", async () => {
    plans.length = 0;
    await gate({ neverAsk: true });
    expect(plans).toEqual(["allow"]);
  });

  it("asks in a webhook run too, where the card expires if nobody answers", async () => {
    plans.length = 0;
    expect(await gate({ trigger: "webhook" })).toBe("asks the user");
    expect(plans).toEqual(["ask"]);
  });

  it("is refused by a rule that blocks the tool", async () => {
    expect(await gate({ rule: "deny" })).toEqual({
      result: { error: expect.stringContaining("is blocked in this space") },
    });
  });
});

describe("gateToolCall: typing into a page after outside content, in Auto", () => {
  const typed = (
    state: { pageUrl?: string; pageUrlUncertain?: boolean },
    actions: Record<string, unknown>[] = [{ kind: "fill", ref: "e2", text: "12 Rua Nova" }],
  ) => {
    const args = { actions };
    const executionId = JSON.stringify(["pi-tool", "main", "call-1"]);
    const request = {
      name: "browser_act",
      requestedName: "browser_act",
      requestedManifestVersion: 1,
      args,
      executionId,
      connectorCall: { tool: "browser_act", args, executionId, route: undefined },
      effectRequest: args,
      replayEffectToolName: "browser_act",
      heldForApproval: false,
      settingsChange: false,
      ignoresAllowRules: false,
    } as unknown as ToolRequest;
    const ctx = {
      deps: { prisma: {}, autoReview: {} },
      run: {
        id: "run-1",
        userId: "user-1",
        spaceId: "space-1",
        botId: "bot-1",
        trigger: "user",
        policySnapshot,
      },
      runId: "run-1",
      bot: { id: "bot-1", name: "Helper" },
      thread: { id: "thread-1" },
      context: { signal: new AbortController().signal },
      source: { ownerStartedRun: true },
      tools: { offered: [browserManifest], connector: new Map(), connectedPlugins: [] },
      state: {
        ...state,
        tainted: true,
        effects: { consumedIds: new Set(), counts: new Map(), occurrences: [] },
      },
      trust: {
        searchResultUrls: new Set<string>(),
        loadTrustedSites: async () => new Set(["example.com"]),
        loadApprovalRules: async () => [],
        loadAutoReviewPreference: async () => ({ enabled: true, skipApprovals: false }),
      },
    };
    return gateToolCall(ctx as never, request, undefined).catch(() => undefined);
  };

  beforeEach(() => {
    reviewOnly.length = 0;
  });

  it("leaves typing on a site the run was given alone, and refuses an uncertain page", async () => {
    await typed({ pageUrl: "https://shop.example.com/address" });
    await expect(
      typed({ pageUrl: "https://shop.example.com/address", pageUrlUncertain: true }),
    ).resolves.toMatchObject({ result: { error: expect.stringContaining("known current page") } });
    await typed({ pageUrl: "https://forms.example.net/" });
    expect(reviewOnly).toEqual([false, true]);
  });

  it("judges typing after a click in the same call, and refuses a click that may change the page", async () => {
    await typed({ pageUrl: "https://shop.example.com/address" }, [
      { kind: "fill", ref: "e2", text: "12 Rua Nova" },
      { kind: "click", ref: "e3" },
    ]);
    await expect(
      typed({ pageUrl: "https://shop.example.com/address" }, [
        { kind: "click", ref: "e9" },
        { kind: "fill", ref: "e2", text: "12 Rua Nova" },
      ]),
    ).resolves.toMatchObject({ result: { error: expect.stringContaining("known current page") } });
    expect(reviewOnly).toEqual([false]);
  });
});

describe("gateToolCall: execution audit", () => {
  it("asks instead of resolving a live reviewer for an old frozen policy", async () => {
    const outcome = await gate({ frozenReviewerMissing: true });
    expect(outcome).toBe("asks the user");
    expect(plans.at(-1)).toBe("ask");
  });

  function auditRows() {
    return vi.mocked(recordAuditEvent).mock.calls.map(([input]) => input);
  }

  it("names the frozen policy, manifest and request digest on a deny", async () => {
    await gate({ rule: "deny" });
    const row = auditRows().find((input) => input.outcome === "denied");
    expect(row).toMatchObject({
      action: "tool.denied",
      outcome: "denied",
      target: { type: "tool", id: "browser_act" },
      metadata: {
        contractVersion: 2,
        stage: "denied",
        botId: "bot-1",
        reason: "rule",
        decision: "deny",
        policyVersion: 1,
        manifestVersion: 1,
        destination: "none,browser-page/https://login.example.test/account",
      },
    });
    expect(row?.metadata?.requestHash).toEqual(expect.any(String));
  });

  it("records an allowed decision before the call runs", async () => {
    vi.mocked(recordEffect).mockResolvedValue({
      duplicate: false,
      effect: { id: "effect-1", status: "intended" },
    } as never);
    const outcome = await gate({ rule: "always_allow", asks: false });
    expect(outcome).toHaveProperty("call");
    const row = auditRows().find((input) => input.action === "tool.policy_decided");
    expect(row).toMatchObject({
      outcome: "success",
      target: { type: "tool", id: "browser_act" },
      metadata: {
        contractVersion: 2,
        stage: "policy_decided",
        botId: "bot-1",
        decision: "allow",
        policyVersion: 1,
        manifestVersion: 1,
        effectId: "effect-1",
      },
    });
  });

  it("rechecks live authorization inside the effect claim before returning a runnable call", async () => {
    vi.mocked(recordEffect).mockResolvedValue({
      duplicate: false,
      effect: { id: "effect-1", status: "intended" },
    } as never);
    vi.mocked(authorizeToolCall)
      .mockResolvedValueOnce({
        allowed: true,
        reasonCode: "allowed",
        roleIds: ["system:org-1:member"],
        departmentIds: [],
      })
      .mockResolvedValueOnce({
        allowed: false,
        reasonCode: "membership_revoked",
        roleIds: [],
        departmentIds: [],
        authorizationSource: "live",
      });
    vi.mocked(claimEffect).mockImplementationOnce(
      async (_deps, _runId, _id, _from, _binding, onClaimed) => {
        await onClaimed?.(tx);
        return true;
      },
    );

    const outcome = await gate({ rule: "always_allow", asks: false });
    expect(outcome).toHaveProperty("call");
    const claimed =
      typeof outcome === "object" && "call" in outcome
        ? await outcome.call.claimOrReturn("intended")
        : undefined;
    expect(claimed).toMatchObject({ error: expect.stringContaining("not permitted") });
    expect(authorizeToolCall).toHaveBeenCalledTimes(2);
    expect(vi.mocked(authorizeToolCall).mock.calls[1]?.[3]).toBe(tx);
    expect(auditRows()).toContainEqual(
      expect.objectContaining({
        action: "tool.denied",
        outcome: "denied",
        metadata: expect.objectContaining({ authorizationReasonCode: "membership_revoked" }),
      }),
    );
  });

  it("refuses a call whose decision could not be recorded", async () => {
    vi.mocked(recordEffect).mockResolvedValue({
      duplicate: false,
      effect: { id: "effect-1", status: "intended" },
    } as never);
    vi.mocked(recordAuditEvent).mockResolvedValueOnce("failed");
    const outcome = await gate({ rule: "always_allow", asks: false });
    expect(outcome).toMatchObject({ result: { error: expect.stringContaining("audit record") } });
  });
});
