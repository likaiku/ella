import type { ToolManifest } from "@ella/adapter-kit";
import { describe, expect, it } from "vitest";
import type { BusinessCapabilityCatalogSource } from "./business-capability-catalog.js";
import { buildBusinessCapabilityCatalog } from "./business-capability-catalog.js";

const spaceA = "space-a";
const spaceB = "space-b";

function manifest(effect: ToolManifest["effect"], risk: ToolManifest["risk"]): ToolManifest {
  return {
    manifestVersion: 1,
    provenance: { source: "builtin", id: "test" },
    effect,
    risk,
    destinations: [],
    secretRequirements: [],
    sandboxRequirements: [],
  };
}

describe("buildBusinessCapabilityCatalog", () => {
  const sources: BusinessCapabilityCatalogSource = {
    spaceId: spaceA,
    builtinTools: [
      { id: "builtin:read_file", name: "read_file", manifest: manifest("read", "L0") },
      { id: "builtin:pay", name: "request_purchase", manifest: manifest("payment", "L2") },
    ],
    agentSkills: [
      {
        id: "skill-1",
        name: "Support playbook",
        spaceIds: [spaceA],
        permitted: true,
      },
      {
        id: "skill-2",
        name: "Other space skill",
        spaceIds: [spaceB],
        permitted: true,
      },
    ],
    mcpServers: [
      {
        id: "mcp-1",
        name: "Docs server",
        spaceIds: [spaceA],
        enabled: true,
        permitted: true,
        tools: [
          {
            id: "mcp-1:list_docs",
            name: "list_docs",
            manifest: manifest("read", "L1"),
          },
        ],
      },
      {
        id: "mcp-disabled",
        name: "Off server",
        spaceIds: [spaceA],
        enabled: false,
        permitted: true,
        tools: [],
      },
      {
        id: "mcp-secret",
        name: "Secrets server",
        spaceIds: [spaceA],
        enabled: true,
        permitted: false,
        tools: [],
      },
    ],
  };

  it("keeps only the current Space, enabled MCP servers, and permitted entries", () => {
    const catalog = buildBusinessCapabilityCatalog(sources);
    expect(catalog.spaceId).toBe(spaceA);
    const ids = catalog.capabilities.map((entry) => entry.id);
    expect(ids).toContain("builtin:read_file");
    expect(ids).toContain("skill-1");
    expect(ids).toContain("mcp-1");
    expect(ids).toContain("mcp-1:list_docs");
    expect(ids).not.toContain("skill-2");
    expect(ids).not.toContain("mcp-disabled");
    expect(ids).not.toContain("mcp-secret");
  });

  it("maps unknown tool effects to HIGH_RISK_WRITE", () => {
    const catalog = buildBusinessCapabilityCatalog({
      ...sources,
      builtinTools: [{ id: "builtin:opaque", name: "opaque", manifest: manifest("unknown", "L0") }],
      agentSkills: [],
      mcpServers: [],
    });
    const opaque = catalog.capabilities.find((entry) => entry.id === "builtin:opaque");
    expect(opaque?.riskLevel).toBe("HIGH_RISK_WRITE");
    expect(opaque?.approvalRequired).toBe(true);
  });

  it("does not leak secret-shaped fields into descriptors", () => {
    const catalog = buildBusinessCapabilityCatalog(sources);
    for (const entry of catalog.capabilities) {
      expect(JSON.stringify(entry)).not.toMatch(/apiKey|password|token|secret/i);
      expect(entry).not.toHaveProperty("endpoint");
      expect(entry).not.toHaveProperty("headers");
    }
  });
});
