import type { RunToolPolicySnapshot, ToolPolicyRequest } from "@ella/adapter-kit";
import { describe, expect, it } from "vitest";
import { evaluateToolPolicy } from "./tool-policy.js";

function snapshot(overrides: Partial<RunToolPolicySnapshot> = {}): RunToolPolicySnapshot {
  return {
    policyVersion: 1,
    actorUserId: "user-1",
    botId: "bot-1",
    approvalMode: "ask",
    rules: [],
    capturedAt: "2026-11-28T00:00:00.000Z",
    ...overrides,
  };
}

function request(overrides: Partial<ToolPolicyRequest> = {}): ToolPolicyRequest {
  return {
    toolName: "write_file",
    manifestVersion: 1,
    provenance: { source: "builtin", id: "write_file" },
    risk: "L1",
    effect: "workspace_write",
    destinations: [{ kind: "workspace", argument: "path" }],
    args: { path: "notes.md" },
    ...overrides,
  };
}

const requestSecretAlternatives: NonNullable<ToolPolicyRequest["destinationAlternatives"]> = [
  [
    { kind: "secret", argument: "credential.name" },
    {
      kind: "external_service",
      service: "web",
      argument: "credential.origin",
      omitWhen: {
        argument: "credential.auth.type",
        values: ["command", "card", "contact"],
      },
    },
  ],
  [{ kind: "connection", argument: "connectionId" }],
  [{ kind: "external_service", service: "web", argument: "oneTimeCode.origin" }],
];

function requestSecret(args: Record<string, unknown>): ToolPolicyRequest {
  return request({
    toolName: "request_secret",
    risk: "L4",
    effect: "secret_access",
    destinations: [],
    destinationAlternatives: requestSecretAlternatives,
    args,
  });
}

describe("unified tool policy", () => {
  it("allows ordinary workspace writes from a frozen Run policy", () => {
    expect(evaluateToolPolicy(snapshot(), request())).toEqual({
      decision: "allow",
      reasonCode: "risk_allowed",
      policyVersion: 1,
      destination: "workspace/notes.md",
    });
  });

  it("follows a frozen rule for network access", () => {
    const network = request({
      toolName: "web_fetch",
      risk: "L2",
      effect: "external_read",
      destinations: [{ kind: "external_service", service: "web", argument: "url" }],
      args: { url: "https://example.com" },
      site: "example.com",
    });
    // With no rule the runtime's site gate decides; the policy floor does not invent an ask.
    expect(evaluateToolPolicy(snapshot(), network).decision).toBe("allow");
    expect(
      evaluateToolPolicy(
        snapshot({
          rules: [
            {
              id: "rule-1",
              effect: "always_allow",
              matchKind: "site",
              matchValue: "example.com",
              createdAt: "2026-11-28T00:00:00.000Z",
            },
          ],
        }),
        network,
      ).decision,
    ).toBe("allow");
    expect(
      evaluateToolPolicy(
        snapshot({
          rules: [
            {
              id: "rule-2",
              effect: "require_approval",
              matchKind: "site",
              matchValue: "example.com",
              createdAt: "2026-11-28T00:00:00.000Z",
            },
          ],
        }),
        network,
      ),
    ).toMatchObject({ decision: "ask", reasonCode: "approval_rule" });
  });

  it("allows delegation: each call the helper makes is gated on its own", () => {
    expect(
      evaluateToolPolicy(
        snapshot(),
        request({
          toolName: "run_subagent",
          risk: "L4",
          effect: "delegation",
          destinations: [{ kind: "run", id: "current" }],
          args: { name: "helper", task: "summarize the notes" },
        }),
      ),
    ).toMatchObject({ decision: "allow", destination: "run/current" });
  });

  it("resolves an external service that takes no per-call destination", () => {
    expect(
      evaluateToolPolicy(
        snapshot(),
        request({
          toolName: "web_search",
          risk: "L2",
          effect: "external_read",
          destinations: [{ kind: "external_service", service: "web-search" }],
          args: { query: "ella" },
        }),
      ),
    ).toMatchObject({ decision: "allow", destination: "web-search" });
  });

  it("lets a deny rule win over an always-allow rule for the same tool", () => {
    const send = request({
      toolName: "send_email",
      risk: "L3",
      effect: "message_send",
      destinations: [{ kind: "external_service", service: "email", argument: "to" }],
      args: { to: "person@example.com" },
    });
    expect(
      evaluateToolPolicy(
        snapshot({
          rules: [
            {
              id: "rule-1",
              effect: "always_allow",
              matchKind: "tool",
              matchValue: "send_email",
              createdAt: "2026-11-28T00:00:00.000Z",
            },
            {
              id: "rule-2",
              effect: "deny",
              matchKind: "tool",
              matchValue: "send_email",
              createdAt: "2026-11-28T00:00:01.000Z",
            },
          ],
        }),
        send,
      ).decision,
    ).toBe("deny");
  });

  it("lets a frozen deny rule block a low-risk call", () => {
    expect(
      evaluateToolPolicy(
        snapshot({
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
        request(),
      ),
    ).toMatchObject({ decision: "deny", reasonCode: "approval_rule" });
  });

  it("fails closed for an unclassified in-process tool and unresolved destinations", () => {
    expect(
      evaluateToolPolicy(snapshot(), request({ effect: "unknown", risk: "L4" })),
    ).toMatchObject({ decision: "deny", reasonCode: "unknown_effect" });
    expect(
      evaluateToolPolicy(
        snapshot(),
        request({
          destinations: [{ kind: "workspace", argument: "path" }],
          args: { path: { nested: true } },
        }),
      ),
    ).toMatchObject({ decision: "deny", reasonCode: "destination_missing" });
  });

  it("resolves a destination whose optional argument is left out to its base scope", () => {
    expect(
      evaluateToolPolicy(
        snapshot(),
        request({
          toolName: "list_files",
          effect: "read",
          risk: "L0",
          destinations: [{ kind: "workspace", argument: "path" }],
          args: {},
        }),
      ),
    ).toMatchObject({ decision: "allow", destination: "workspace" });
  });

  it("treats an explicitly empty workspace path as the base scope", () => {
    expect(
      evaluateToolPolicy(
        snapshot(),
        request({
          toolName: "list_files",
          effect: "read",
          risk: "L0",
          destinations: [{ kind: "workspace", argument: "path" }],
          args: { path: "" },
        }),
      ),
    ).toMatchObject({ decision: "allow", destination: "workspace" });
    expect(
      evaluateToolPolicy(
        snapshot(),
        request({
          toolName: "list_files",
          effect: "read",
          risk: "L0",
          destinations: [{ kind: "workspace", argument: "path" }],
          args: { path: "   " },
        }),
      ),
    ).toMatchObject({ decision: "allow", destination: "workspace" });
  });

  it("resolves a resource that carries no revision to its connector identity", () => {
    expect(
      evaluateToolPolicy(
        snapshot(),
        request({
          toolName: "remote_write",
          destinations: [],
          route: {
            connectorId: "connector-1",
            resourceId: "resource-1",
            toolName: "write",
          },
        }),
      ).destination,
    ).toBe("connector-1/resource-1");
    expect(
      evaluateToolPolicy(
        snapshot(),
        request({
          toolName: "remote_write",
          destinations: [],
          route: {
            connectorId: "connector-1",
            resourceId: "resource-1",
            resourceRevision: 7,
            toolName: "write",
          },
        }),
      ).destination,
    ).toBe("connector-1/resource-1@7");
  });

  it("fails closed for an unclassified connector with no explicit read-only capability", () => {
    expect(
      evaluateToolPolicy(
        snapshot(),
        request({
          toolName: "get_everything",
          provenance: {
            source: "mcp",
            serverId: "server-1",
            toolName: "get_everything",
            annotations: {},
          },
          effect: "unknown",
          destinations: [],
          args: {},
          route: { connectorId: "mcp", resourceId: "server-1", toolName: "get_everything" },
        }),
      ),
    ).toMatchObject({ decision: "deny", reasonCode: "unknown_effect" });
  });

  it("accepts only an explicit non-destructive read-only capability for an unknown connector", () => {
    const call = request({
      toolName: "get_everything",
      provenance: {
        source: "mcp",
        serverId: "server-1",
        toolName: "get_everything",
        annotations: { readOnlyHint: true },
      },
      effect: "unknown",
      destinations: [],
      args: {},
      route: { connectorId: "mcp", resourceId: "server-1", toolName: "get_everything" },
    });
    expect(evaluateToolPolicy(snapshot(), call)).toMatchObject({ decision: "allow" });
    expect(
      evaluateToolPolicy(snapshot(), {
        ...call,
        provenance: {
          source: "mcp",
          serverId: "server-1",
          toolName: "get_everything",
          annotations: { readOnlyHint: true, destructiveHint: true },
        },
      }),
    ).toMatchObject({ decision: "deny", reasonCode: "unknown_effect" });
    expect(evaluateToolPolicy(snapshot(), { ...call, readOnly: false })).toMatchObject({
      decision: "deny",
      reasonCode: "unknown_effect",
    });
    expect(
      evaluateToolPolicy(snapshot(), {
        ...call,
        readOnly: true,
        provenance: {
          source: "mcp",
          serverId: "server-1",
          toolName: "get_everything",
          annotations: { readOnlyHint: true, destructiveHint: true },
        },
      }),
    ).toMatchObject({ decision: "deny", reasonCode: "unknown_effect" });
  });

  it("binds a browser action to the page it will act on", () => {
    const call = request({
      toolName: "browser_act",
      effect: "computer_control",
      destinations: [{ kind: "browser", id: "current" }],
      args: { actions: [{ kind: "fill", text: "private" }] },
      browserPageUrl: "https://shop.example.com/address",
    });
    expect(evaluateToolPolicy(snapshot(), call).destination).toBe(
      "browser/current,browser-page/https://shop.example.com/address",
    );
  });

  it.each([
    {
      args: { credential: { name: "login", origin: "https://example.com" } },
      destination: "secret/login,web/https://example.com",
    },
    {
      args: { connectionId: "connection-1" },
      destination: "connection/connection-1",
    },
    {
      args: { oneTimeCode: { origin: "https://example.com" } },
      destination: "web/https://example.com",
    },
    ...(["command", "card", "contact"] as const).map((type) => ({
      args: { credential: { name: "deploy_key", auth: { type } } },
      destination: "secret/deploy_key",
    })),
  ])("resolves the destination selected by request_secret arguments", ({ args, destination }) => {
    expect(evaluateToolPolicy(snapshot(), requestSecret(args))).toMatchObject({
      decision: "allow",
      destination,
    });
  });

  it.each(["command", "card", "contact"] as const)(
    "omits only the missing site for a siteless %s credential",
    (type) => {
      expect(
        evaluateToolPolicy(
          snapshot(),
          requestSecret({ credential: { name: "deploy_key", origin: "", auth: { type } } }),
        ),
      ).toMatchObject({ decision: "allow", destination: "secret/deploy_key" });
      const origin = "https://example.com";
      expect(
        evaluateToolPolicy(
          snapshot(),
          requestSecret({ credential: { name: "deploy_key", origin, auth: { type } } }),
        ),
      ).toMatchObject({
        decision: "allow",
        destination: `secret/deploy_key,web/${origin}`,
      });
    },
  );

  it.each([
    { name: "login without a site", credential: { name: "site", auth: { type: "login" } } },
    {
      name: "API credential without a site",
      credential: { name: "api", auth: { type: "bearer" } },
    },
    { name: "unknown auth", credential: { name: "other", auth: { type: "invalid" } } },
    { name: "missing auth and site", credential: { name: "other" } },
  ])("fails closed for $name", ({ credential }) => {
    expect(evaluateToolPolicy(snapshot(), requestSecret({ credential }))).toMatchObject({
      decision: "deny",
      reasonCode: "destination_missing",
    });
  });

  it("rejects arguments that select no declared destination alternative", () => {
    expect(
      evaluateToolPolicy(
        snapshot(),
        request({
          destinations: [],
          destinationAlternatives: [
            [{ kind: "secret", argument: "credential.name" }],
            [{ kind: "connection", argument: "connectionId" }],
          ],
          args: { unrelated: "value" },
        }),
      ),
    ).toMatchObject({ decision: "deny", reasonCode: "destination_missing" });
  });

  it.each(["ask_user", "request_takeover", "find_tool", "catalog_read"] as const)(
    "treats %s as an effect-free control",
    (control) => {
      expect(
        evaluateToolPolicy(snapshot(), request({ control, effect: "none", destinations: [] })),
      ).toMatchObject({ decision: "allow", reasonCode: "side_effect_free_control" });
    },
  );
});
