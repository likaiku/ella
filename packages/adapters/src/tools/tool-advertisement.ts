import type { ConnectorTool } from "@ella/adapter-kit";
import { ToolManifestSchema } from "@ella/adapter-kit";
import {
  parametersFor,
  validateDeclaredToolSchema,
} from "../runtime/pi/tools/pi-runtime-tool-parameters.js";

export function assertAdvertisedTools(toolDefs: readonly ConnectorTool[]): void {
  for (const tool of toolDefs) {
    if (!tool.manifest) {
      throw new Error(`Tool ${tool.name} has no server-authored manifest`);
    }
    const parsed = ToolManifestSchema.safeParse(tool.manifest);
    if (!parsed.success) {
      throw new Error(`Tool ${tool.name} has an invalid manifest`, {
        cause: parsed.error,
      });
    }
    if (parsed.data.provenance.source === "builtin" && parsed.data.provenance.id !== tool.name) {
      throw new Error(`Tool ${tool.name} has mismatched built-in manifest provenance`);
    }
    validateDeclaredToolSchema(tool);
    parametersFor(tool);
  }
}

export function isAdvertisedTool(tool: ConnectorTool): boolean {
  try {
    assertAdvertisedTools([tool]);
    return true;
  } catch {
    return false;
  }
}
