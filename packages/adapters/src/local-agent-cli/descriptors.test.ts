import { describe, expect, it } from "vitest";
import { modelProviders } from "../models/model-provider-registry.js";
import { localAgentCliDescriptors } from "./registry.js";

/** The version line each tool prints, as documented by the tool itself. */
const DOCUMENTED_OUTPUT: Record<string, string> = {
  codex: "codex-cli 0.156.0",
  claude: "2.1.280 (Claude Code)",
  cursor: "2026.02.17-6c8a1c3",
};

function descriptor(provider: string) {
  const found = localAgentCliDescriptors.find((entry) => entry.provider === provider);
  if (!found) throw new Error(`no descriptor for ${provider}`);
  return found;
}

describe("local agent CLI descriptors", () => {
  it("names the host-credential model provider each detected tool can run", () => {
    for (const entry of localAgentCliDescriptors) {
      expect(modelProviders[entry.modelProvider as keyof typeof modelProviders]?.hostCredentials)
        .toMatchObject({ resolvedAtRequest: true });
    }
  });

  it("parses the version each tool prints", () => {
    for (const entry of localAgentCliDescriptors) {
      expect(
        entry.parseVersion(DOCUMENTED_OUTPUT[entry.provider] ?? ""),
        entry.provider,
      ).not.toBeNull();
    }
  });

  it("reads a bare codex version as well as the prefixed one", () => {
    expect(descriptor("codex").parseVersion("0.160.2")).toBe("0.160.2");
  });

  it("reports nothing when the output holds no version, so probing can try the next copy", () => {
    for (const entry of localAgentCliDescriptors) {
      expect(entry.parseVersion("command not found"), entry.provider).toBeNull();
    }
  });

  it("claims a floor only where the bridge needs one", () => {
    expect(descriptor("codex").minimumVersion).toEqual([0, 156, 0]);
    expect(descriptor("claude").minimumVersion).toEqual([2, 1, 280]);
    expect(descriptor("cursor").minimumVersion).toBeNull();
  });
});
