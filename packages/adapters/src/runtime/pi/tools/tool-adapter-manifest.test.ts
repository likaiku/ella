import type { ConnectorTool } from "@ella/adapter-kit";
import { describe, expect, it } from "vitest";
import { builtinAgentTools } from "../../../tools/builtin.tool-definition.js";
import { agentToolDefinitions, namedAgentTools } from "./tool-adapter.js";

const readFile = builtinAgentTools.find((tool) => tool.name === "read_file")!;

function tool(overrides: Partial<ConnectorTool> = {}): ConnectorTool {
  return {
    ...readFile,
    name: "connector_read",
    manifest: {
      ...readFile.manifest!,
      provenance: { source: "integration", integrationId: "test", toolName: "read" },
    },
    ...overrides,
  };
}

describe("tool advertisement manifest boundary", () => {
  it("rejects a tool without server-authored authorization metadata", () => {
    const { manifest: _manifest, ...unclassified } = tool();
    expect(() => agentToolDefinitions([unclassified])).toThrow(/manifest/i);
  });

  it("rejects a tool whose manifest provenance is not its producer", () => {
    expect(() =>
      agentToolDefinitions([
        tool({
          manifest: {
            ...readFile.manifest!,
            provenance: { source: "model", id: "assistant" },
          } as unknown as ConnectorTool["manifest"],
        }),
      ]),
    ).toThrow(/manifest/i);
  });

  it("rejects an uncompilable schema before listing the tool", () => {
    expect(() =>
      agentToolDefinitions([
        tool({ inputSchema: { type: "object", properties: { value: { type: "mystery" } } } }),
      ]),
    ).toThrow(/unsupported type/i);
  });

  it("compiles the declared schema even when Pi has a handwritten equivalent", () => {
    expect(() =>
      agentToolDefinitions([
        tool({
          name: "write_file",
          inputSchema: { type: "object", properties: { value: { type: "mystery" } } },
        }),
      ]),
    ).toThrow(/unsupported type/i);
  });

  it("advertises the validated getter-backed schema without rereading it", () => {
    const lazy = tool();
    let reads = 0;
    Object.defineProperty(lazy, "inputSchema", {
      enumerable: true,
      get: () => {
        reads += 1;
        return reads <= 2
          ? { type: "object" }
          : { type: "object", properties: { value: { type: "mystery" } } };
      },
    });

    const [advertised] = namedAgentTools([lazy]);
    expect(advertised!.tool.inputSchema).toEqual({ type: "object" });
    expect(reads).toBe(1);
  });

  it("rejects an invalid deferred built-in instead of hiding it behind use_tool", () => {
    const deferred = builtinAgentTools.find((candidate) => candidate.name === "generate_image")!;
    expect(() => agentToolDefinitions([{ ...deferred, manifest: undefined }])).toThrow(/manifest/i);
  });
});
