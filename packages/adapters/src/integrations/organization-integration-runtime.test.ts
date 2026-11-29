import { organizationIntegrationIdForTool, organizationIntegrationToolName } from "@ella/core";
import type { PrismaClient } from "@ella/db";
import { describe, expect, it } from "vitest";
import { organizationIntegrationContext } from "./connection-context.js";
import {
  authorizeOrganizationIntegrationTool,
  organizationSharingForKind,
} from "./organization-integration-runtime.js";

describe("organization integration tools", () => {
  it("reads the integration from the slug an organization MCP server was configured with", () => {
    expect(organizationIntegrationIdForTool("mcp__org-abc123__search")).toBe("abc123");
    expect(organizationIntegrationIdForTool("mcp__org-abc123__threads__read")).toBe("abc123");
  });

  it("reads the server's own tool name, which grants name", () => {
    expect(organizationIntegrationToolName("mcp__org-abc123__search")).toBe("search");
    expect(organizationIntegrationToolName("mcp__org-abc123__threads__read")).toBe("threads__read");
    expect(organizationIntegrationToolName("mcp__mail__search")).toBeUndefined();
  });

  it("leaves personal MCP and builtin tools alone", () => {
    expect(organizationIntegrationIdForTool("mcp__mail__search")).toBeUndefined();
    expect(organizationIntegrationIdForTool("read_file")).toBeUndefined();
    expect(organizationIntegrationIdForTool("mcp__org-__search")).toBeUndefined();
  });

  it("passes a tool that names no integration through without a database read", async () => {
    const prisma = new Proxy(
      {},
      {
        get() {
          throw new Error("a personal tool must not read organization integrations");
        },
      },
    ) as unknown as PrismaClient;
    for (const toolName of ["mcp__mail__search", "read_file"]) {
      await expect(
        authorizeOrganizationIntegrationTool(prisma, {
          toolName,
          organizationId: "organization-1",
          spaceId: "space-1",
          userId: "user-1",
        }),
      ).resolves.toEqual({ allowed: true });
    }
  });

  it("supports sharing only for integrations whose provider executes an organization account", () => {
    expect(organizationSharingForKind("mcp")).toBe("supported");
    expect(organizationSharingForKind("managed")).toBe("refused");
    expect(organizationSharingForKind("openapi")).toBe("refused");
    expect(organizationSharingForKind("graphql")).toBe("refused");
  });

  it("serializes organization integrations as metadata without grants or secrets", () => {
    expect(
      organizationIntegrationContext([
        {
          id: "integration-1",
          kind: "mcp",
          catalogKey: "remote-mcp",
          providerIdentity: "mcp.example.test",
        },
      ]),
    ).toEqual({
      organizationIntegrations: [
        {
          integrationId: "integration-1",
          kind: "mcp",
          catalogKey: "remote-mcp",
          providerIdentity: "mcp.example.test",
        },
      ],
    });
  });
});
