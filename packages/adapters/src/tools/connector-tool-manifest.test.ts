import { describe, expect, it } from "vitest";
import {
  graphqlToolManifest,
  integrationToolManifest,
  mcpToolManifest,
  openapiToolManifest,
} from "./connector-tool-manifest.js";

describe("connector tool manifests", () => {
  it("preserves MCP hints without allowing them to lower the conservative boundary", () => {
    const manifest = mcpToolManifest("server-1", "send", {
      readOnlyHint: true,
      destructiveHint: true,
      openWorldHint: true,
    });
    expect(manifest).toMatchObject({
      provenance: {
        source: "mcp",
        serverId: "server-1",
        toolName: "send",
        annotations: { readOnlyHint: true, destructiveHint: true, openWorldHint: true },
      },
      risk: "L4",
      effect: "unknown",
    });
  });

  it("does not infer authorization from an OpenAPI GET or GraphQL query", () => {
    expect(openapiToolManifest("connector-1", "listThings", "GET", "/things")).toMatchObject({
      risk: "L4",
      effect: "unknown",
    });
    expect(graphqlToolManifest("connector-1", "things", "query")).toMatchObject({
      risk: "L4",
      effect: "unknown",
    });
  });

  it("classifies an explicitly authored read-only operation without trusting its method", () => {
    expect(openapiToolManifest("connector-1", "listThings", "GET", "/things", true)).toMatchObject({
      risk: "L2",
      effect: "external_read",
    });
    expect(graphqlToolManifest("connector-1", "things", "query", true)).toMatchObject({
      risk: "L2",
      effect: "external_read",
    });
    expect(openapiToolManifest("connector-1", "listThings", "POST", "/things", true)).toMatchObject(
      { risk: "L4", effect: "unknown" },
    );
    expect(graphqlToolManifest("connector-1", "things", "mutation", true)).toMatchObject({
      risk: "L4",
      effect: "unknown",
    });
  });

  it("records trusted integration identity with an unknown effect", () => {
    expect(integrationToolManifest("connector-1", "sync")).toMatchObject({
      provenance: { source: "integration", integrationId: "connector-1", toolName: "sync" },
      risk: "L4",
      effect: "unknown",
    });
  });
});
