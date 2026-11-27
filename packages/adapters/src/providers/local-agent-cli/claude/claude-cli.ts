import type { LocalAgentCliDescriptor } from "../../../local-agent-cli/descriptor.js";

/**
 * `claude --version` prints `2.1.280 (Claude Code)`. The floor matches the one the cli-model
 * bridge enforces before it starts a turn, so the list and a run agree on what is usable.
 */
export const claudeLocalAgentCli: LocalAgentCliDescriptor = {
  provider: "claude",
  modelProvider: "claude-code",
  name: "Claude Code",
  command: "claude",
  minimumVersion: [2, 1, 280],
  parseVersion(output) {
    const match = /(\d+)\.(\d+)\.(\d+)/u.exec(output);
    if (!match) return null;
    return `${Number(match[1])}.${Number(match[2])}.${Number(match[3])}`;
  },
  installGuideUrl: null,
};
