import { join } from "node:path";
import type { LocalAgentCliDescriptor } from "../../../local-agent-cli/descriptor.js";

/**
 * The editor's own `cursor` command is not this tool: the agent launcher is `cursor-agent`, and
 * Cursor's installer puts it in `~/.local/bin` (`%LOCALAPPDATA%\cursor-agent` on Windows).
 */
export const cursorLocalAgentCli: LocalAgentCliDescriptor = {
  provider: "cursor",
  modelProvider: "cursor-agent",
  name: "Cursor",
  command: "cursor-agent",
  minimumVersion: null,
  /** Cursor prints a build like `2026.09.28-64d2043`, which has no order to compare. */
  parseVersion(output) {
    const version =
      output
        .split(/\r?\n/u)
        .find((line) => line.trim())
        ?.trim() ?? "";
    return /^\d{4}\.\d{2}\.\d{2}(?:-\d{2}-\d{2}-\d{2})?-[0-9a-f]{7,40}$/iu.test(version)
      ? version
      : null;
  },
  installGuideUrl: "https://cursor.com/cli",
  fallbackPaths: ({ platform, home, env }) => {
    const localAppData = env.LOCALAPPDATA?.trim();
    if (platform === "win32" && localAppData) {
      return [`${localAppData}\\cursor-agent\\cursor-agent.cmd`];
    }
    return [join(home, ".local", "bin", "cursor-agent")];
  },
};
