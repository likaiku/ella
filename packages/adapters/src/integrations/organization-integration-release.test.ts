import { organizationIntegrationReleaseFromSource } from "@ella/core";
import type { PrismaClient } from "@ella/db";
import { resolveOrganizationIntegrationGrantForSubject } from "@ella/db";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { authorizeOrganizationIntegrationTool } from "./organization-integration-runtime.js";

const grant = vi.mocked(resolveOrganizationIntegrationGrantForSubject);
const log = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }));

vi.mock("@ella/db", () => ({ resolveOrganizationIntegrationGrantForSubject: vi.fn() }));
vi.mock("@ella/logging", () => ({ getLogger: () => log }));

function database(status: "connected" | "disabled", kind = "mcp") {
  const findFirst = vi.fn().mockResolvedValue({ kind, status });
  return {
    prisma: { organizationIntegrationResource: { findFirst } } as unknown as PrismaClient,
    findFirst,
  };
}

const call = {
  toolName: "mcp__org-integration-1__search",
  organizationId: "organization-1",
  spaceId: "space-1",
  userId: "user-1",
  botId: "bot-1",
};

const off = organizationIntegrationReleaseFromSource({});
const shadow = organizationIntegrationReleaseFromSource({ INTEGRATION_HUB_MODE: "shadow" });
const enforce = organizationIntegrationReleaseFromSource({ INTEGRATION_HUB_MODE: "enforce" });

beforeEach(() => {
  vi.clearAllMocks();
});

describe("organization integration release gate", () => {
  it("refuses without reading anything when the hub is off", async () => {
    const { prisma, findFirst } = database("connected");
    await expect(
      authorizeOrganizationIntegrationTool(prisma, { ...call, release: off }),
    ).resolves.toEqual({
      allowed: false,
      reasonCode: "integration_hub_off",
      integrationId: "integration-1",
    });
    expect(findFirst).not.toHaveBeenCalled();
    expect(grant).not.toHaveBeenCalled();
  });

  it("refuses an organization a gray release does not name", async () => {
    const gray = organizationIntegrationReleaseFromSource({
      INTEGRATION_HUB_MODE: "gray",
      INTEGRATION_HUB_GRAY_ORGS: "organization-2",
    });
    const { prisma, findFirst } = database("connected");
    await expect(
      authorizeOrganizationIntegrationTool(prisma, { ...call, release: gray }),
    ).resolves.toMatchObject({ allowed: false, reasonCode: "integration_hub_off" });
    expect(findFirst).not.toHaveBeenCalled();
  });

  it("enforces for an organization a gray release names", async () => {
    const gray = organizationIntegrationReleaseFromSource({
      INTEGRATION_HUB_MODE: "gray",
      INTEGRATION_HUB_GRAY_ORGS: "organization-1",
    });
    const { prisma } = database("connected");
    grant.mockResolvedValue({
      allowed: true,
      reason: "allowed",
      grantIds: ["grant-1"],
      deniedBy: null,
    });
    await expect(
      authorizeOrganizationIntegrationTool(prisma, { ...call, release: gray }),
    ).resolves.toEqual({ allowed: true, integrationId: "integration-1" });
  });

  it("still refuses a published integration whose grant was revoked", async () => {
    const { prisma } = database("connected");
    grant.mockResolvedValue({ allowed: false, reason: "no_grant", grantIds: [], deniedBy: null });
    await expect(
      authorizeOrganizationIntegrationTool(prisma, { ...call, release: enforce }),
    ).resolves.toEqual({
      allowed: false,
      reasonCode: "integration_grant_denied",
      integrationId: "integration-1",
    });
  });

  it("records a shadow decision and leaves the outcome to V3", async () => {
    const { prisma } = database("connected");
    grant.mockResolvedValue({ allowed: false, reason: "no_grant", grantIds: [], deniedBy: null });
    await expect(
      authorizeOrganizationIntegrationTool(prisma, { ...call, release: shadow }),
    ).resolves.toEqual({ allowed: true, integrationId: "integration-1" });
    expect(log.info).toHaveBeenCalledWith(
      "organization integration shadow decision",
      expect.objectContaining({
        organizationId: "organization-1",
        integrationId: "integration-1",
        wouldAllow: false,
        reasonCode: "integration_grant_denied",
      }),
    );
  });

  it("does not shadow a tool that reads no integration, and never logs a secret", async () => {
    const { prisma } = database("connected");
    await expect(
      authorizeOrganizationIntegrationTool(prisma, {
        ...call,
        toolName: "mcp__mail__search",
        release: shadow,
      }),
    ).resolves.toEqual({ allowed: true });
    expect(log.info).not.toHaveBeenCalled();
  });

  it("denies a tool that names another organization's integration as unavailable", async () => {
    // The lookup carries the caller's organization, so another organization's row is invisible.
    const findFirst = vi.fn().mockResolvedValue(null);
    const prisma = { organizationIntegrationResource: { findFirst } } as unknown as PrismaClient;
    await expect(
      authorizeOrganizationIntegrationTool(prisma, {
        ...call,
        organizationId: "organization-2",
        release: enforce,
      }),
    ).resolves.toEqual({
      allowed: false,
      reasonCode: "integration_unavailable",
      integrationId: "integration-1",
    });
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "integration-1", organizationId: "organization-2" } }),
    );
  });
});
