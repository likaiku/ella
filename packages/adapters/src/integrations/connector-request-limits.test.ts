import { reserveConnectorRequest, runAsSystem } from "@ella/db";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { McpHttpRateLimitError } from "../mcp/mcp-http-rate-limit.js";
import {
  connectorRequestLimitsFromEnv,
  createConnectorRequestAdmission,
} from "./connector-request-limits.js";

vi.mock("@ella/db", () => ({
  reserveConnectorRequest: vi.fn(),
  runAsSystem: vi.fn((_label: string, work: () => unknown) => work()),
}));

const reserve = vi.mocked(reserveConnectorRequest);
const system = vi.mocked(runAsSystem);
const spaceFind = vi.fn(async () => ({ organizationId: "org-1" }));

function settings(value: Record<string, unknown> = {}) {
  return connectorRequestLimitsFromEnv({
    INTEGRATION_REQUEST_LIMITS: JSON.stringify({
      connection: { limit: 10, windowSeconds: 60 },
      ...value,
    }),
  })!;
}

function prisma() {
  return {
    space: { findFirstOrThrow: spaceFind },
  } as never;
}

describe("connector request limit configuration", () => {
  it("leaves quotas unconfigured when the environment variable is absent", () => {
    expect(connectorRequestLimitsFromEnv({})).toBeUndefined();
  });

  it.each([
    ["not json", "not-json"],
    ["a zero limit", JSON.stringify({ connection: { limit: 0, windowSeconds: 60 } })],
    ["an unknown field", JSON.stringify({ unexpected: true })],
  ])("rejects %s instead of silently weakening the policy", (_name, raw) => {
    expect(() => connectorRequestLimitsFromEnv({ INTEGRATION_REQUEST_LIMITS: raw })).toThrow(
      "INTEGRATION_REQUEST_LIMITS",
    );
  });

  it("rejects duplicate provider groups and a connection assigned to two groups", () => {
    const group = {
      limit: 5,
      windowSeconds: 30,
      connectionIds: ["conn-1"],
    };
    expect(() =>
      connectorRequestLimitsFromEnv({
        INTEGRATION_REQUEST_LIMITS: JSON.stringify({
          providerGroups: [
            { ...group, id: "one" },
            { ...group, id: "two", connectionIds: ["conn-1"] },
          ],
        }),
      }),
    ).toThrow("assigns a connection more than once");
  });
});

describe("connector request admission", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    reserve.mockResolvedValue(undefined);
    spaceFind.mockResolvedValue({ organizationId: "org-1" });
  });

  it("namespaces installed and MCP connection quotas separately", async () => {
    const installed = await createConnectorRequestAdmission(
      prisma(),
      settings(),
      "installed",
    )({
      id: "conn-1",
      spaceId: "space-1",
    });
    const mcp = await createConnectorRequestAdmission(
      prisma(),
      settings(),
      "mcp",
    )({
      id: "conn-1",
      spaceId: "space-1",
    });

    await installed?.(undefined);
    await mcp?.(undefined);

    expect(reserve.mock.calls[0]?.[1]).toEqual([
      { key: JSON.stringify(["connection", "installed", "conn-1"]), limit: 10, windowSeconds: 60 },
    ]);
    expect(reserve.mock.calls[1]?.[1]).toEqual([
      { key: JSON.stringify(["connection", "conn-1"]), limit: 10, windowSeconds: 60 },
    ]);
  });

  it("uses the Space's current organization only for the organization quota", async () => {
    spaceFind.mockResolvedValue({ organizationId: "org-current" });
    const db = prisma();
    const admit = await createConnectorRequestAdmission(
      db,
      settings({ organization: { limit: 100, windowSeconds: 3600 } }),
      "mcp",
    )({ id: "conn-1", spaceId: "space-1" });

    await admit?.(undefined);

    expect(system).toHaveBeenCalledWith("resolve connector quota ownership", expect.any(Function));
    expect(reserve.mock.calls[0]?.[1]).toEqual(
      expect.arrayContaining([
        {
          key: JSON.stringify(["organization", "org-current"]),
          limit: 100,
          windowSeconds: 3600,
        },
      ]),
    );
  });

  it("adds the connection's provider group quota", async () => {
    const configured = connectorRequestLimitsFromEnv({
      INTEGRATION_REQUEST_LIMITS: JSON.stringify({
        providerGroups: [
          {
            id: "group-1",
            limit: 4,
            windowSeconds: 20,
            connectionIds: ["conn-1"],
          },
        ],
      }),
    })!;
    const admit = await createConnectorRequestAdmission(
      prisma(),
      configured,
      "installed",
    )({
      id: "conn-1",
      spaceId: "space-1",
    });

    await admit?.(undefined);

    expect(reserve.mock.calls[0]?.[1]).toEqual([
      { key: JSON.stringify(["provider", "group-1"]), limit: 4, windowSeconds: 20 },
    ]);
  });

  it("surfaces the quota reset time as a retryable rate limit", async () => {
    reserve.mockResolvedValue(new Date("2026-12-01T00:01:00.000Z").getTime());
    const admit = await createConnectorRequestAdmission(
      prisma(),
      settings(),
      "mcp",
    )({
      id: "conn-1",
      spaceId: "space-1",
    });

    await expect(admit?.(undefined)).rejects.toMatchObject({
      retryAt: new Date("2026-12-01T00:01:00.000Z").getTime(),
      source: "quota",
    });
    await expect(admit?.(undefined)).rejects.toBeInstanceOf(McpHttpRateLimitError);
  });

  it("does not resolve an organization when that quota is not configured", async () => {
    const db = prisma();
    const findOrganization = spaceFind;
    await createConnectorRequestAdmission(
      db,
      settings(),
      "mcp",
    )({
      id: "conn-1",
      spaceId: "space-1",
    });
    expect(findOrganization).not.toHaveBeenCalled();
  });
});
