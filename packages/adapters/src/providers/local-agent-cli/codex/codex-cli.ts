import type { LocalAgentCliDescriptor } from "../../../local-agent-cli/descriptor.js";

/**
 * `codex --version` prints `codex-cli 0.46.0`. 0.156.0 is the oldest build whose command line the
 * planned app-server bridge targets, the same floor the reference desktop app enforces.
 */
export const codexLocalAgentCli: LocalAgentCliDescriptor = {
  provider: "codex",
  modelProvider: "codex-cli",
  name: "Codex",
  command: "codex",
  minimumVersion: [0, 156, 0],
  parseVersion(output) {
    const match = /(?:codex-cli\s+)?(\d+)\.(\d+)\.(\d+)/iu.exec(output);
    if (!match) return null;
    return `${Number(match[1])}.${Number(match[2])}.${Number(match[3])}`;
  },
  installGuideUrl: "https://github.com/openai/codex",
  fallbackPaths: ({ platform, env }) => {
    const localAppData = env.LOCALAPPDATA?.trim();
    if (platform === "win32" && localAppData) {
      return [`${localAppData}\\Programs\\OpenAI\\Codex\\bin\\codex.exe`];
    }
    return [];
  },
};
