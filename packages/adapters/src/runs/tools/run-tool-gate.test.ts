import type { ConnectorTool } from "@ella/adapter-kit";
import type * as Core from "@ella/core";
import { APPROVAL_EXECUTION_TTL_MS } from "@ella/core";
import { approvalRequestHash } from "@ella/core/node/approval-effect-key";
import type * as Db from "@ella/db";
import { APPROVAL_EXPIRED_RESULT, recordAuditEvent } from "@ella/db";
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
import { CATALOG_APPROVAL_TOOL, claimEffect, recordEffect } from "../lifecycle/run-effects.js";
import { gateToolCall } from "./run-tool-gate.js";
import type { ToolRequest } from "./run-tool-request.js";
import { resolveToolRequest } from "./run-tool-request.js";

const plans = vi.hoisted(() => [] as string[]);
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
}));
// Recording the effect a person answers is where an ask begins; the test stops there.
vi.mock("../lifecycle/run-effects.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  recordEffect: vi.fn(async () => {
    throw new Error("asks the user");
  }),
  claimEffect: vi.fn(async () => true),
}));

beforeEach(() => {
  vi.mocked(recordAuditEvent).mockClear();
  vi.mocked(recordEffect)
    .mockReset()
    .mockImplementation(async () => {
      throw new Error("asks the user");
    });
  vi.mocked(claimEffect).mockReset().mockResolvedValue(true);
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
      tainted: false,
      effects: { consumedIds: new Set(), counts: new Map(), occurrences: [] },
    },
    trust: {
      loadApprovalRules: async () =>
        options.rule
          ? [{ effect: options.rule, matchKind: "tool", matchValue: "browser_act" }]
          : [],
      loadAutoReviewPreference: async () => ({
        enabled: false,
        skipApprovals: Boolean(options.neverAsk),
      }),
    },
  };
  return gateToolCall(ctx as never, request, undefined).then(
    (outcome) => outcome,
    (error: Error) => error.message,
  );
}

describe("gateToolCall: stored approval binding", () => {
  const args = { path: "notes.md" };
  const toolName = "read_file";
  const destination = "workspace/notes.md";
  const now = Date.parse("2026-11-28T00:00:00.000Z");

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
      approvalRequestedToolName: toolName,
      approvalRequestedManifestVersion: 1,
      approvalRequestHash: approvalRequestHash({
        actorUserId: "user-1",
        botId: "bot-1",
        runId: "run-1",
        toolName,
        manifestVersion: 1,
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
        manifest: {
          manifestVersion: 1,
          provenance: { source: "builtin", id: toolName },
          risk: "L2",
          effect: "external_read",
          destinations: [{ kind: "workspace", argument: "path" }],
          secretRequirements: [],
          sandboxRequirements: [],
        },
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
    expect(claimEffect).toHaveBeenCalledWith(
      expect.anything(),
      "run-1",
      "effect-1",
      "approved",
      expect.objectContaining({ toolName, destination }),
      expect.any(Function),
    );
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
    const requestHash = approvalRequestHash({
      actorUserId: "user-1",
      botId: "bot-1",
      runId: "run-1",
      toolName: resolvedName,
      manifestVersion: 1,
      requestedToolName: requestedName,
      requestedManifestVersion,
      destination,
      request: canonicalRequest,
    });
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
      approvalRequestedToolName: requestedName,
      approvalRequestedManifestVersion: requestedManifestVersion,
      approvalRequestHash: requestHash,
      approvalDestination: destination,
      approvedByUserId: "approver-1",
      approvedAt: new Date(now),
      expiresAt: new Date(now + APPROVAL_EXECUTION_TTL_MS),
    };
    const liveInner = options.liveRouteOverride
      ? { ...inner, route: { ...route, ...options.liveRouteOverride } }
      : inner;
    const liveTool =
      options.livePath === "catalog"
        ? liveWrapper
        : { ...liveInner, name: options.liveName ?? resolvedName };
    const offered = [liveTool];
    const connector = new Map<string, ConnectorTool>([[liveTool.name, liveTool]]);
    const ctx = {
      deps: {
        prisma: { attempt: { count: async () => 1 } },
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

  it("leaves typing on a site the run was given alone, and judges it once a desktop action may have moved the page", async () => {
    await typed({ pageUrl: "https://shop.example.com/address" });
    await typed({ pageUrl: "https://shop.example.com/address", pageUrlUncertain: true });
    await typed({ pageUrl: "https://forms.example.net/" });
    expect(reviewOnly).toEqual([false, true, true]);
  });

  it("judges typing after a click in the same call, which can leave the page", async () => {
    await typed({ pageUrl: "https://shop.example.com/address" }, [
      { kind: "fill", ref: "e2", text: "12 Rua Nova" },
      { kind: "click", ref: "e3" },
    ]);
    await typed({ pageUrl: "https://shop.example.com/address" }, [
      { kind: "click", ref: "e9" },
      { kind: "fill", ref: "e2", text: "12 Rua Nova" },
    ]);
    expect(reviewOnly).toEqual([false, true]);
  });
});

describe("gateToolCall: execution audit", () => {
  function auditRows() {
    return vi.mocked(recordAuditEvent).mock.calls.map(([input]) => input);
  }

  it("names the frozen policy, manifest and request digest on a deny", async () => {
    await gate({ rule: "deny" });
    const row = auditRows().find((input) => input.outcome === "denied");
    expect(row).toMatchObject({
      action: "tool.call",
      target: { type: "tool", id: "browser_act" },
      metadata: {
        reason: "rule",
        decision: "deny",
        policyVersion: 1,
        manifestVersion: 1,
        destination: "none",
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
    const row = auditRows().find((input) => input.action === "tool.decision");
    expect(row).toMatchObject({
      outcome: "success",
      target: { type: "tool", id: "browser_act" },
      metadata: {
        decision: "allow",
        policyVersion: 1,
        manifestVersion: 1,
        effectId: "effect-1",
      },
    });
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
