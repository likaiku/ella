import { AgentBehaviorConfigV1Schema } from "@ella/contracts";
import { describe, expect, it } from "vitest";
import {
  BUILDER_PANEL_IDS,
  BUILDER_PANEL_TITLES,
  panelForPath,
  UNEDITABLE_CONFIG_PATHS,
} from "./builder-fields";

type ZodNode = {
  _zod: {
    def: {
      type: string;
      shape?: Record<string, ZodNode>;
      innerType?: ZodNode;
      element?: ZodNode;
    };
  };
};

function collectLeafPaths(schema: ZodNode, prefix: string, out: Set<string>) {
  const def = schema._zod.def;
  if (def.type === "object" && def.shape) {
    for (const [key, child] of Object.entries(def.shape)) {
      collectLeafPaths(child, prefix ? `${prefix}.${key}` : key, out);
    }
    return;
  }
  if (def.type === "optional" && def.innerType) {
    collectLeafPaths(def.innerType, prefix, out);
    return;
  }
  if (def.type === "array" && def.element) {
    collectLeafPaths(def.element, prefix, out);
    return;
  }
  out.add(prefix);
}

describe("builder field coverage", () => {
  const paths = new Set<string>();
  collectLeafPaths(AgentBehaviorConfigV1Schema as unknown as ZodNode, "", paths);

  it("finds every leaf of the config schema", () => {
    expect(paths).toContain("instructions.system");
    expect(paths).toContain("capabilities.builtinTools.id");
    expect(paths).toContain("capabilities.mcpServers.allowedTools");
    expect(paths).toContain("capabilities.computer.computerId");
    expect(paths).toContain("safety.requestedPermissions");
    expect(paths).toContain("metadata.tags");
  });

  it("maps every editable field to a panel", () => {
    const unmapped = [...paths].filter(
      (path) => !UNEDITABLE_CONFIG_PATHS.has(path) && panelForPath(path) === null,
    );
    expect(unmapped).toEqual([]);
  });

  it("keeps only schemaVersion outside every panel", () => {
    const unmapped = [...paths].filter((path) => panelForPath(path) === null);
    expect(unmapped).toEqual(["schemaVersion"]);
  });

  it("gives every panel a field and a title", () => {
    const used = new Set([...paths].map((path) => panelForPath(path)));
    for (const id of BUILDER_PANEL_IDS) {
      expect(used.has(id)).toBe(true);
      expect(BUILDER_PANEL_TITLES[id].length).toBeGreaterThan(0);
    }
  });

  it("does not invent panels for unknown paths", () => {
    expect(panelForPath("runtime.container")).toBeNull();
    expect(panelForPath("capabilities.plugins")).toBeNull();
  });

  it("has no field the builder could hold a secret in", () => {
    const secretish = [...paths].filter((path) =>
      /secret|token|credential|password|api.?key/i.test(path),
    );
    expect(secretish).toEqual([]);
  });
});
