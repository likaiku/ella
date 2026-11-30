import type { ConnectorTool } from "@ella/adapter-kit";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { composioMcpToolFields } from "../providers/integration/composio/composio-batch.js";
import { mcpToolManifest } from "../tools/connector-tool-manifest.js";

/** The ConnectorTool fields every MCP server's tool maps the same way; name, description
 * and app routing differ by caller. */
export function mcpToolFields(
  tool: Tool,
  endpoint: string | null | undefined,
  serverId: string,
): Pick<ConnectorTool, "inputSchema" | "readOnly" | "batch" | "outgoingDraft" | "manifest"> {
  if (!serverId?.trim()) throw new Error("MCP tool discovery requires a server identity");
  return {
    inputSchema: tool.inputSchema as Record<string, unknown>,
    manifest: mcpToolManifest(serverId, tool.name, tool.annotations),
    readOnly: tool.annotations?.readOnlyHint === true && tool.annotations.destructiveHint !== true,
    ...composioMcpToolFields(tool.name, endpoint),
  };
}
